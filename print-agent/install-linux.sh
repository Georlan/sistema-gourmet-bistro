#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
PYTHON_BIN="${PYTHON_BIN:-python3}"
DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share}"
CONFIG_HOME="${XDG_CONFIG_HOME:-$HOME/.config}"
INSTALL_DIR="$DATA_HOME/koma-print-agent"
SERVICE=koma-print-agent.service
ACTIVE_LINK="$INSTALL_DIR/current"
ACTIVATION_PENDING="$INSTALL_DIR/.linux-activation-pending"
RUNTIMES_DIR="$INSTALL_DIR/runtimes"
UNIT_DIR="$CONFIG_HOME/systemd/user"
UNIT_FILE="$UNIT_DIR/koma-print-agent.service"
RECOVERY_UNIT_FILE="$UNIT_DIR/koma-print-agent-recover.service"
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
    if [[ -d "$INSTALL_DIR" ]]; then
        exec 8>"$INSTALL_DIR/.install.lock"
        if ! flock -n 8 || [[ -e "$ACTIVATION_PENDING" ]]; then
            echo "[ERRO] Ativação de impressão em andamento ou interrompida. Não remova os dados; aguarde a recuperação." >&2
            exit 1
        fi
    fi
    echo "[KÔMA] Desinstalando o Kôma Print Agent..."
    systemctl --user stop koma-print-agent.service >/dev/null 2>&1 || true
    systemctl --user disable koma-print-agent.service >/dev/null 2>&1 || true
    rm -f "$UNIT_FILE" "$RECOVERY_UNIT_FILE"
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

required_commands=("$PYTHON_BIN" systemctl install flock mktemp sync timeout)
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
    remote_commands.py
    simulator.py
    dispatcher.py
    api_client.py
    retry_budget.py
    hardware_preflight.py
    journal.py
    linux_activation.py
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
# The independent recovery unit runs stdlib-only Python; do not bind
# its entrypoint to a candidate venv that a rollback may discard.
python_service="$(command -v "$PYTHON_BIN")"
for base in "$INSTALL_DIR" "$UNIT_DIR" "$python_service"; do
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

if [[ -e "$ACTIVATION_PENDING" ]]; then
    # A retry can recover before preparing dependencies; it never stops a
    # running process. If the service is active let its guard recover first.
    case "$(service_state)" in
        inactive|failed)
            "$PYTHON_BIN" "$SCRIPT_DIR/linux_activation.py" recover "$INSTALL_DIR" "$UNIT_FILE"
            echo "[INFO] Instalação interrompida recuperada. Confira o serviço antes de tentar novamente." >&2 ;;
        *)
            echo "[ERRO] Ativação em recuperação. Aguarde o serviço antes de tentar novamente." >&2 ;;
    esac
    exit 1
fi

# Preserve custom legacy files, including config.json, journal.db and .venv.
# A nova unidade passa o config explicitamente; o worker mantém o mesmo journal.
candidate="$(mktemp -d "$RUNTIMES_DIR/runtime.XXXXXXXX")"
backup="$(mktemp -d "$UNIT_DIR/.koma-print-install.XXXXXXXX")"
pending=0
staged=0
previous_enabled=0
credential_file="$HOME/.config/koma-print-agent/credentials.json"
status_file="$HOME/.config/koma-print-agent/status.json"
prev_state=""

activation() {
    "$python_candidate" "$candidate/linux_activation.py" "$1" "$INSTALL_DIR" "$UNIT_FILE" "${@:2}"
}

finish() {
    local original_rc=$? state
    trap - EXIT HUP INT TERM
    set +e
    if (( pending )) && [[ ! -f "$candidate/.activated" && -f "$ACTIVATION_PENDING" ]]; then
        # The installer still owns the lock. Prove the staged candidate has
        # stopped before allowing the previous unit to run again.
        if (( staged )); then
            state="$(service_state)"
            if [[ "$state" != inactive && "$state" != failed ]] &&
                    ! { activation is-staged "$(systemctl --user show "$SERVICE" -p MainPID --value)" &&
                        systemctl --user stop "$SERVICE" && state="$(service_state)" &&
                        [[ "$state" == inactive || "$state" == failed ]]; }; then
                echo "[ERRO] Ativação aguardando recuperação. Não inicie outro agente." >&2
                exit 1
            fi
        fi
        if ! activation recover; then
            echo "[ERRO] Ativação aguardando recuperação. A cópia anterior foi preservada." >&2
            exit 1
        fi
    fi
    if [[ ! -f "$candidate/.activated" ]]; then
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
if [[ -f "$UNIT_FILE" ]] && systemctl --user is-enabled --quiet "$SERVICE"; then
    previous_enabled=1
fi
# A primeira instalação é a única que pode solicitar pareamento. O probe
# instalado valida a autorização sem anúncio de presença.
if [[ ! -f "$UNIT_FILE" && ! -L "$ACTIVE_LINK" && ! -f "$INSTALL_DIR/config.json" && ! -f "$credential_file" ]]; then
    echo "[KÔMA] Conectando este computador ao restaurante..."
    (
        cd "$INSTALL_DIR"
        KOMA_CONFIG_FILE="$INSTALL_DIR/config.json" activation pair
    )
fi

{
    printf '%s\n' \
        '[Unit]' \
        'Description=Integração de impressão do Kôma (Kôma Print Agent)' \
        'Wants=network-online.target' \
        'After=network-online.target' \
        'OnFailure=koma-print-agent-recover.service' \
        '' \
        '[Service]' \
        'Type=simple' \
        "WorkingDirectory=$INSTALL_DIR" \
        'Environment=PYTHONUNBUFFERED=1' \
        'Environment=KOMA_HB_SEC=5' \
        "Environment=\"KOMA_CONFIG_FILE=$INSTALL_DIR/config.json\"" \
        'Environment=PATH=/usr/local/bin:/usr/bin:/bin' \
        "ExecStart=\"$python_candidate\" \"$candidate/linux_activation.py\" serve \"$INSTALL_DIR\" \"$UNIT_FILE\"" \
        'Restart=always' \
        'RestartSec=3' \
        'RestartPreventExitStatus=2 74' \
        'SuccessExitStatus=2' \
        'TimeoutStopSec=15' \
        'NoNewPrivileges=true' \
        'PrivateTmp=true' \
        'UMask=0077' \
        '' \
        '[Install]' \
        'WantedBy=default.target'
} > "$backup/candidate.service"
# Do not use a private mount/user namespace in this *separate* socket-only
# helper: systemd's user control socket authenticates the caller's UID.
{
    printf '%s\n' \
        '[Unit]' \
        'Description=Recuperação local de uma ativação de impressão interrompida' \
        '' \
        '[Service]' \
        'Type=oneshot' \
        "WorkingDirectory=$INSTALL_DIR" \
        'Environment=XDG_RUNTIME_DIR=%t' \
        'UnsetEnvironment=DBUS_SESSION_BUS_ADDRESS SYSTEMCTL_FORCE_BUS' \
        'Environment=PATH=/usr/local/bin:/usr/bin:/bin' \
        "ExecStart=\"$python_service\" \"$INSTALL_DIR/linux_activation.py\" recover-service \"$INSTALL_DIR\" \"$UNIT_FILE\"" \
        'TimeoutStartSec=45' \
        'NoNewPrivileges=true' \
        'RestrictAddressFamilies=AF_UNIX' \
        'UMask=0077'
} > "$backup/recovery.service"

# Last guard just before changing the unit: pairing/preparation may take time.
case "$(service_state)" in
    inactive|failed) ;;
    *) echo "[ERRO] O agente voltou a rodar. Nenhuma versão foi trocada." >&2; exit 1 ;;
esac
pending=1
activation prepare "$prev_state" "$previous_enabled"
# Never present the previous heartbeat as the newly staged version. Do
# this before installing its unit: recovery will republish prior status.
rm -f -- "$status_file"
staged=1
activation install-recovery "$backup/recovery.service"
activation stage "$backup/candidate.service"
systemctl --user daemon-reload
systemctl --user start "$SERVICE"

for ((attempt=0; attempt<30; attempt++)); do
    state="$(service_state)"
    if [[ "$state" == active && -f "$candidate/.activation-probed" ]]; then
        break
    fi
    if [[ "$state" == failed || "$state" == inactive ]]; then
        break
    fi
    sleep 1
done
if [[ "$state" != active || ! -f "$candidate/.activation-probed" ]]; then
    echo "[ERRO] A nova versão não confirmou acesso ao KÔMA. Nenhum trabalho foi processado por ela." >&2
    exit 1
fi
# Keep the lock inherited by this bounded command: if the installer dies
# mid-enable, recovery must not race a still-finishing unit-file change.
timeout 20s systemctl --user enable "$SERVICE"
sync -f -- "$candidate" "$UNIT_DIR"
# This durable choice is the last rollback-safe step. After it the worker
# may dispatch real jobs; never switch back automatically from this point.
activation commit
exec 8>&-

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
    echo "[ERRO] A nova versão foi ativada, mas ainda não confirmou presença. Confira o serviço e a fila; não repita impressões incertas." >&2
    exit 1
fi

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
