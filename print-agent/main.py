#!/usr/bin/env python3
"""Ponto de entrada do Kôma Print Agent multiplataforma."""

import logging
import os
from pathlib import Path
import sys

from config import AgentConfig, parse_cli_args
from api_client import AGENT_VERSION, AgentAuthenticationError, KomaApiClient
from worker import run_agent_loop
from agent_runtime import AgentAlreadyRunning, AgentStatus, single_instance, configure_file_logging, show_agent_status

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    datefmt="%Y-%m-%d %H:%M:%S",
)

# O código 2 significa "pareamento explícito necessário". No Linux, a unit
# systemd usa RestartPreventExitStatus=2 para não abrir/reabrir o navegador em
# loop quando a autorização precisa de ação humana.
PAIRING_REQUIRED_EXIT = 2


def main() -> int:
    if sys.argv[1:] in (["--status"], ["--status-json"]):
        return show_agent_status(json_output=sys.argv[1] == "--status-json")
    config = parse_cli_args(AgentConfig.load())
    try:
        with single_instance():
            configure_file_logging()
            reporter = AgentStatus(AGENT_VERSION) if not config.pair_only else None
            exit_code = run(config, reporter)
            # No Windows, o Agendador de Tarefas executa pythonw main.py em background.
            # Se o processo retornar código != 0, o Windows considera falha e aciona
            # RestartCount 999 a cada 1 minuto. Encerrar o processo com 0 quando
            # a pausa foi intencional (pareamento necessário) informa ao Windows que
            # a tarefa foi concluída normalmente e interrompe o loop de reinício.
            if sys.platform == "win32" and exit_code == PAIRING_REQUIRED_EXIT:
                return 0
            return exit_code
    except AgentAlreadyRunning:
        print("[KÔMA] O conector já está aberto neste computador.")
        return 0


def _activation_pending() -> bool:
    # Only staged Linux installs set this; never remove the previous worker's
    # local credential when the candidate has not been activated.
    activation_file = os.getenv("KOMA_PRINT_ACTIVATION_FILE")
    return bool(activation_file and not Path(activation_file).is_file())


def run(config: AgentConfig, reporter=None) -> int:
    if reporter is not None:
        reporter.publish("checking")

    while True:
        if not config.agent_token:
            if not config.pair_only:
                print(
                    "[PAREAMENTO] Este computador precisa ser autorizado. "
                    "Use 'Preparar impressão' no Kôma para iniciar uma única conexão segura."
                )
                if reporter is not None:
                    reporter.publish("pairing_required")
                return PAIRING_REQUIRED_EXIT

            from pairing import pair_agent

            print("[PAREAMENTO] Nenhuma credencial local encontrada. Abrindo o Kôma...")
            paired_token = pair_agent()
            if not paired_token:
                print(
                    "[PAREAMENTO] Autorização não concluída. "
                    "Tente novamente por 'Preparar impressão' quando estiver pronto."
                )
                return 1
            config.agent_token = paired_token
            config.agent_token_source = "credentials"
            print("[PAREAMENTO] Computador conectado com sucesso.")

        try:
            # Valida inclusive no modo --pair-only. Assim o instalador não
            # declara pronta uma credencial que o backend já revogou.
            probe = KomaApiClient(config.api_url, config.agent_token)
            try:
                probe.heartbeat()
            finally:
                probe.session.close()
        except AgentAuthenticationError:
            from pairing import clear_stored_token

            if not _activation_pending():
                clear_stored_token(config.agent_token, config.config_path)
            config.agent_token = ""
            config.agent_token_source = ""
            if config.pair_only:
                print(
                    "[PAREAMENTO] A autorização anterior foi revogada. "
                    "Solicitando uma nova conexão segura..."
                )
                continue
            print(
                "[PAREAMENTO] A autorização anterior foi revogada. "
                "Use 'Preparar impressão' para autorizar este computador novamente."
            )
            if reporter is not None:
                reporter.publish("pairing_required")
            return PAIRING_REQUIRED_EXIT

        if config.pair_only:
            print("[PAREAMENTO] Credencial local pronta. Nenhum token precisa ser copiado.")
            return 0

        try:
            if reporter is None:
                loop_exit = run_agent_loop(config)
            else:
                loop_exit = run_agent_loop(config, status_reporter=reporter)
                if not loop_exit:
                    reporter.publish("stopped")
            return int(loop_exit) if isinstance(loop_exit, int) and loop_exit != 0 else 0
        except AgentAuthenticationError:
            from pairing import clear_stored_token

            if not _activation_pending():
                clear_stored_token(config.agent_token, config.config_path)
            config.agent_token = ""
            config.agent_token_source = ""
            print(
                "[PAREAMENTO] A autorização deste computador foi revogada. "
                "O serviço foi pausado sem abrir navegador; use 'Preparar impressão'."
            )
            if reporter is not None:
                reporter.publish("pairing_required")
            return PAIRING_REQUIRED_EXIT


if __name__ == "__main__":
    sys.exit(main())
