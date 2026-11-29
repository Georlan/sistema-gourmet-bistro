#!/usr/bin/env bash
set -euo pipefail

# Manipulador do protocolo koma-print://.
#
# O launcher é deliberadamente idempotente: clicar várias vezes em
# "Preparar impressão", inclusive a partir de abas diferentes, nunca deve abrir
# vários pareamentos/navegadores ao mesmo tempo.
DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share}"
CONFIG_HOME="${XDG_CONFIG_HOME:-$HOME/.config}"
INSTALL_DIR="$DATA_HOME/koma-print-agent"
RUNTIME_DIR="$INSTALL_DIR"
if [[ -L "$INSTALL_DIR/current" ]]; then
    RUNTIME_DIR="$INSTALL_DIR/current"
fi
VENV_DIR="$RUNTIME_DIR/.venv"
# Serialize pairing/start with the installer. Legacy launchers fall back to
# their old path, and Linux still uses a single systemd service and worker lock.
if [[ -d "$INSTALL_DIR" ]]; then
    exec 8>"$INSTALL_DIR/.install.lock"
    flock -n 8 || exit 0
fi
CREDENTIALS_FILE="$CONFIG_HOME/koma-print-agent/credentials.json"
LOCK_FILE="${XDG_RUNTIME_DIR:-/tmp}/koma-print-pairing-${UID}.lock"

has_local_credential() {
    [[ -x "$VENV_DIR/bin/python" && -f "$RUNTIME_DIR/pairing.py" ]] || return 1
    (
        cd "$RUNTIME_DIR"
        "$VENV_DIR/bin/python" -c \
            'from pairing import load_stored_token; raise SystemExit(0 if load_stored_token() else 1)' \
            >/dev/null 2>&1
    )
}

service_state="$(systemctl --user show koma-print-agent.service -p ActiveState --value 2>/dev/null || true)"
if [[ "$service_state" == "active" || "$service_state" == "activating" ]]; then
    exit 0
fi

# Com credencial local, nunca abrimos navegador: apenas reativamos o worker.
if has_local_credential; then
    systemctl --user start koma-print-agent.service
    exit 0
fi

if ! command -v flock >/dev/null 2>&1; then
    echo "[KÔMA] Não foi possível iniciar o pareamento: comando 'flock' ausente." >&2
    exit 1
fi

# Single-flight entre cliques, abas e processos diferentes.
exec 9>"$LOCK_FILE"
if ! flock -n 9; then
    exit 0
fi

# Revalida depois do lock para fechar a corrida entre duas chamadas quase
# simultâneas: a primeira pode já ter concluído enquanto a segunda esperava.
service_state="$(systemctl --user show koma-print-agent.service -p ActiveState --value 2>/dev/null || true)"
if [[ "$service_state" == "active" || "$service_state" == "activating" ]]; then
    exit 0
fi
if has_local_credential; then
    systemctl --user start koma-print-agent.service
    exit 0
fi

if [[ ! -x "$VENV_DIR/bin/python" || ! -f "$RUNTIME_DIR/main.py" ]]; then
    echo "[KÔMA] Agente local incompleto. Execute o instalador novamente." >&2
    exit 1
fi

# pairing.py reconhece esta flag e não tenta adquirir um segundo flock dentro
# do processo filho. O fd 9 permanece aberto durante todo o pareamento.
export KOMA_PAIRING_LOCK_HELD=1
(
    cd "$INSTALL_DIR"
    KOMA_CONFIG_FILE="$INSTALL_DIR/config.json" "$VENV_DIR/bin/python" "$RUNTIME_DIR/main.py" --pair-only
)

if has_local_credential; then
    systemctl --user start koma-print-agent.service
fi
