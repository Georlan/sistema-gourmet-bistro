#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
PYTHON_BIN="${PYTHON_BIN:-python3}"
DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share}"
CONFIG_HOME="${XDG_CONFIG_HOME:-$HOME/.config}"
INSTALL_DIR="$DATA_HOME/koma-print-agent"
SERVICE=koma-print-agent.service
ACTIVE_LINK="$INSTALL_DIR/current"
RUNTIMES_DIR="$INSTALL_DIR/runtimes"
UNIT_DIR="$CONFIG_HOME/systemd/user"
UNIT_FILE="$UNIT_DIR/koma-print-agent.service"
APPLICATION_DIR="$DATA_HOME/applications"
DESKTOP_FILE="$APPLICATION_DIR/koma-print-agent.desktop"

ACTION="install"
for arg in "$@"; do
    case "$arg" in
        --update) ACTION="update" ;;
        --uninstall) ACTION="uninstall" ;;
        --purge) ACTION="purge" ;;
        -h|--help)
            echo "Uso: $0 [--update | --uninstall | --purge]"
            exit 0
            ;;
    esac
done

if [[ "$ACTION" == "uninstall" || "$ACTION" == "purge" ]]; then
    echo "[KÔMA] Desinstalando o Kôma Print Agent..."
    systemctl --user stop koma-print-agent.service >/dev/null 2>&1 || true
    systemctl --user disable koma-print-agent.service >/dev/null 2>&1 || true
    rm -f "$UNIT_FILE"
    systemctl --user daemon-reload >/dev/null 2>&1 || true
    if command -v xdg-mime >/dev/null 2>&1 && [[ -f "$DESKTOP_FILE" ]]; then
        xdg-mime uninstall "$DESKTOP_FILE" >/dev/null 2>&1 || true
    fi
    rm -f "$DESKTOP_FILE"
    if [[ "$ACTION" == "purge" ]]; then
        rm -rf "$INSTALL_DIR"
        rm -rf "$CONFIG_HOME/koma-print-agent"
        echo "[OK] Kôma Print Agent e todas as configurações foram removidos."
    else
        echo "[OK] Kôma Print Agent desinstalado com sucesso."
        echo "[INFO] Tokens e configurações preservados em $CONFIG_HOME/koma-print-agent e $INSTALL_DIR."
    fi
    exit 0
fi

# A instalacao requer o pacote completo. Nunca baixar a main privada
# anonimamente nem solicitar tokens do GitHub aos restaurantes.
if [[ ! -f "$SCRIPT_DIR/main.py" ]]; then
    echo "[ERRO] Pacote local do KOMA Print Agent ausente. Solicite o ZIP oficial ao suporte, extraia-o inteiro e execute bash print-agent/install-linux.sh da pasta extraida." >&2
    exit 1
fi

required_commands=("$PYTHON_BIN" systemctl install flock mktemp cp mv readlink)
for command_name in "${required_commands[@]}"; do
    if ! command -v "$command_name" >/dev/null 2>&1; then
        echo "[ERRO] Comando obrigatório não encontrado: $command_name" >&2
        exit 1
    fi
done

required_files=(
    main.py
    config.py
    pairing.py
    worker.py
    wake_listener.py
    simulator.py
    dispatcher.py
    api_client.py
    retry_budget.py
    hardware_preflight.py
    journal.py
    requirements.txt
    constraints.txt
    agent_runtime.py
    endpoints.py
    printer_profiles.py
    koma-print-launcher.sh
)
adapter_files=(
    __init__.py
    base.py
    escpos.py
    file.py
    linux.py
    windows.py
    transports.py
)

for source_file in "${required_files[@]}"; do
    if [[ ! -f "$SCRIPT_DIR/$source_file" || -L "$SCRIPT_DIR/$source_file" ]]; then
        echo "[ERRO] Arquivo de impressão ausente: $source_file" >&2
        exit 1
    fi
done
for source_file in "${adapter_files[@]}"; do
    if [[ ! -f "$SCRIPT_DIR/adapters/$source_file" || -L "$SCRIPT_DIR/adapters/$source_file" ]]; then
        echo "[ERRO] Adaptador ausente: adapters/$source_file" >&2
        exit 1
    fi
done

# Estado de um serviço de outro ambiente ou gerenciador inacessível não
# equivale a serviço parado. Não abre dois consumidores para o mesmo journal.
service_state() {
    systemctl --user show "$SERVICE" -p ActiveState --value
}

# Unit specifiers e expansão de argumentos não devem vir de variáveis XDG.
# Espaços em caminhos são permitidos dentro dos argumentos com aspas.
for base in "$INSTALL_DIR" "$UNIT_DIR"; do
    case "$base" in
        /*) ;;
        *) echo "[ERRO] Use caminhos XDG absolutos." >&2; exit 1 ;;
    esac
    if [[ "$base" == *['"\$%']* || "$base" == *$'\\'* || "$base" == *$'\n'* || "$base" == *$'\r'* ]]; then
        echo "[ERRO] Caminho XDG incompatível com o serviço de impressão." >&2
        exit 1
    fi
done
mkdir -p "$INSTALL_DIR" "$RUNTIMES_DIR" "$UNIT_DIR"
exec 8>"$INSTALL_DIR/.install.lock"
if ! flock -n 8; then
    echo "[ERRO] Já há uma instalação ou preparação da impressão em andamento." >&2
    exit 1
fi

# Preserve custom legacy files, including config.json, journal.db and .venv.
# A nova unidade passa o config explicitamente; o worker mantém o mesmo journal.
candidate="$(mktemp -d "$RUNTIMES_DIR/runtime.XXXXXXXX")"
candidate_rel="runtimes/${candidate##*/}"
backup="$(mktemp -d "$UNIT_DIR/.koma-print-install.XXXXXXXX")"
pending=0
committed=0
had_unit=0
had_active_link=0
previous_enabled=0
credential_file="$HOME/.config/koma-print-agent/credentials.json"
status_file="$HOME/.config/koma-print-agent/status.json"
safe_to_remove=1
prev_state=""

set_current() {
    ln -s -- "$1" "$candidate/.current-link" &&
    mv -Tf -- "$candidate/.current-link" "$ACTIVE_LINK"
}

finish() {
    local original_rc=$? state
    trap - EXIT HUP INT TERM
    set +e
    if (( pending && ! committed )); then
        # Stop the candidate and prove the manager has actually released it
        # before restoring anything that could launch the previous worker.
        safe_to_remove=0
        if systemctl --user stop "$SERVICE" &&
                state="$(service_state)" &&
                [[ "$state" == inactive || "$state" == failed ]]; then
            if (( had_unit )); then
                if cp -p -- "$backup/previous.service" "$backup/restore.service" &&
                        mv -Tf -- "$backup/restore.service" "$UNIT_FILE"; then
                    safe_to_remove=1
                fi
            elif rm -f -- "$UNIT_FILE"; then
                safe_to_remove=1
            fi
            if (( safe_to_remove )); then
                if (( had_active_link )); then
                    set_current "$(cat "$backup/previous-target")" || safe_to_remove=0
                else
                    rm -f -- "$ACTIVE_LINK" || safe_to_remove=0
                fi
            fi
            if (( safe_to_remove )) && systemctl --user daemon-reload; then
                if (( had_unit && previous_enabled )) && [[ "$prev_state" == inactive ]]; then
                    if systemctl --user start "$SERVICE"; then
                        echo "[INFO] Instalação anterior restaurada e reiniciada." >&2
                    else
                        echo "[ERRO] Instalação anterior restaurada, mas não foi possível reiniciar o serviço." >&2
                    fi
                else
                    echo "[INFO] Configuração anterior restaurada sem iniciar outro agente." >&2
                fi
            else
                safe_to_remove=0
            fi
        fi
        if (( ! safe_to_remove )); then
            echo "[ERRO] Não foi seguro concluir a restauração automática. Não inicie outro agente; verifique o serviço e o histórico." >&2
            echo "[INFO] A cópia anterior foi preservada em $backup." >&2
            exit 1
        fi
    fi
    if (( ! committed && safe_to_remove )); then
        rm -rf -- "$candidate"
    fi
    rm -rf -- "$backup"
    exit "$original_rc"
}
trap finish EXIT
trap 'exit 1' HUP INT TERM

if [[ -e "$ACTIVE_LINK" && ! -L "$ACTIVE_LINK" ]] ||
        [[ -e "$UNIT_FILE" && ! -f "$UNIT_FILE" ]] || [[ -L "$UNIT_FILE" ]]; then
    echo "[ERRO] Instalação local não padronizada. Nenhum serviço foi alterado." >&2
    exit 1
fi

echo "[KÔMA] Preparando a nova versão sem interromper a atual..."
mkdir -p "$candidate/adapters"
for source_file in "${required_files[@]}"; do
    install -m 0644 -- "$SCRIPT_DIR/$source_file" "$candidate/$source_file"
done
chmod 0755 "$candidate/koma-print-launcher.sh"
for source_file in "${adapter_files[@]}"; do
    install -m 0644 -- "$SCRIPT_DIR/adapters/$source_file" "$candidate/adapters/$source_file"
done
"$PYTHON_BIN" -m venv "$candidate/.venv"
python_candidate="$candidate/.venv/bin/python"
"$python_candidate" -m pip install --disable-pip-version-check --quiet -r "$candidate/requirements.txt"
"$python_candidate" -m pip check --disable-pip-version-check
# Validate the actual installed entrypoints; compileall alone misses imports.
(
    cd "$candidate"
    "$python_candidate" -c 'import main, pairing; from api_client import AGENT_VERSION; print(AGENT_VERSION)'
    "$python_candidate" main.py --status-json >/dev/null
)

# A versão legada não garante drenagem entre spooler e gravação no SQLite.
# Não pare uma instalação ativa automaticamente, mesmo se parecer ociosa.
prev_state="$(service_state)"
case "$prev_state" in
    inactive|failed) ;;
    *)
        echo "[ERRO] O agente não está comprovadamente parado ($prev_state). Nenhuma versão foi trocada." >&2
        echo "[INFO] Agende a troca com a fila vazia e nenhuma impressão em andamento. Sem forçar encerramento." >&2
        exit 1 ;;
esac
if [[ -f "$UNIT_FILE" ]]; then
    cp -p -- "$UNIT_FILE" "$backup/previous.service"
    had_unit=1
    if systemctl --user is-enabled --quiet "$SERVICE"; then
        previous_enabled=1
    fi
fi
if [[ -L "$ACTIVE_LINK" ]]; then
    readlink -- "$ACTIVE_LINK" > "$backup/previous-target"
    had_active_link=1
fi
# New pairing is a first-install action. An update must not open the browser or
# replace an existing installation's authorization.
if (( ! had_unit && ! had_active_link )) && [[ ! -f "$INSTALL_DIR/config.json" && ! -f "$credential_file" ]]; then
    echo "[KÔMA] Conectando este computador ao restaurante..."
    (
        cd "$INSTALL_DIR"
        KOMA_CONFIG_FILE="$INSTALL_DIR/config.json" "$python_candidate" "$candidate/main.py" --pair-only
    )
fi

{
    printf '%s\n' \
        '[Unit]' \
        'Description=Integração de impressão do Kôma (Kôma Print Agent)' \
        'Wants=network-online.target' \
        'After=network-online.target' \
        '' \
        '[Service]' \
        'Type=simple' \
        "WorkingDirectory=$INSTALL_DIR" \
        'Environment=PYTHONUNBUFFERED=1' \
        'Environment=KOMA_HB_SEC=5' \
        "Environment=\"KOMA_CONFIG_FILE=$INSTALL_DIR/config.json\"" \
        "Environment=\"KOMA_PRINT_ACTIVATION_FILE=$candidate/.activated\"" \
        'Environment=PATH=/usr/local/bin:/usr/bin:/bin' \
        "ExecStart=\"$python_candidate\" \"$candidate/main.py\"" \
        'Restart=always' \
        'RestartSec=3' \
        'RestartPreventExitStatus=2' \
        'SuccessExitStatus=2' \
        'TimeoutStopSec=15' \
        'NoNewPrivileges=true' \
        'PrivateTmp=true' \
        'UMask=0077' \
        '' \
        '[Install]' \
        'WantedBy=default.target'
} > "$backup/candidate.service"
chmod 0644 "$backup/candidate.service"
# Last guard just before changing the unit: pairing/preparation may take time.
case "$(service_state)" in
    inactive|failed) ;;
    *) echo "[ERRO] O agente voltou a rodar. Nenhuma versão foi trocada." >&2; exit 1 ;;
esac
pending=1
mv -Tf -- "$backup/candidate.service" "$UNIT_FILE"
set_current "$candidate_rel"
# Never accept a heartbeat left by a previous process or same-version repair.
rm -f -- "$status_file"
systemctl --user daemon-reload
systemctl --user start "$SERVICE"

confirmed=0
for ((attempt=0; attempt<30; attempt++)); do
    state="$(service_state)"
    if [[ "$state" == active ]] && "$python_candidate" - "$candidate" <<'PY_STATUS'
import sys
sys.path.insert(0, sys.argv[1])
from agent_runtime import read_agent_status
from api_client import AGENT_VERSION
status = read_agent_status()
raise SystemExit(0 if status["state"] == "connected"
                 and status["last_contact_at"] is not None
                 and status["version"] == AGENT_VERSION else 1)
PY_STATUS
    then
        confirmed=1
        break
    fi
    if [[ "$state" == failed || "$state" == inactive ]]; then
        break
    fi
    sleep 1
done
if (( ! confirmed )); then
    echo "[ERRO] A nova versão não confirmou conexão com o KÔMA. A atualização não foi concluída." >&2
    exit 1
fi
systemctl --user enable "$SERVICE"
# Keep the queue paused until candidate start and acknowledgement are proven.
: > "$candidate/.activated"
committed=1

mkdir -p "$APPLICATION_DIR"
{
    printf '%s\n' \
        '[Desktop Entry]' \
        'Name=Kôma Impressão' \
        'Comment=Prepara a impressão do Kôma' \
        'Type=Application' \
        'NoDisplay=true' \
        "Exec=\"$ACTIVE_LINK/koma-print-launcher.sh\" %u" \
        'MimeType=x-scheme-handler/koma-print;' \
        'Terminal=false'
} > "$DESKTOP_FILE"
chmod 0644 "$DESKTOP_FILE"
if command -v xdg-mime >/dev/null 2>&1; then
    xdg-mime default koma-print-agent.desktop x-scheme-handler/koma-print >/dev/null 2>&1 || true
fi
echo "[OK] KÔMA Print conectado na nova versão. O pareamento e o histórico local foram preservados."
echo "[KÔMA] Diagnóstico: journalctl --user -u koma-print-agent.service -f"
