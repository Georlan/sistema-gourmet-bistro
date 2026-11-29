#!/usr/bin/env bash
set -euo pipefail
[[ "${GITHUB_ACTIONS:-}" == true && "${RUNNER_OS:-}" == Linux ]]
user=koma-print-qa
! id "$user" >/dev/null 2>&1
testroot="$(mktemp -d /tmp/koma-print-native.XXXXXXXX)"
cleanup() {
  if id "$user" >/dev/null 2>&1; then
    sudo loginctl disable-linger "$user" || true
    sudo loginctl terminate-user "$user" || true
    sudo userdel -r "$user" || true
  fi
  rm -rf -- "$testroot"
}
trap cleanup EXIT
chmod 0755 "$testroot"
mkdir "$testroot/wheelhouse" "$testroot/fixture"
python -m pip download --only-binary=:all: -r print-agent/requirements.txt --dest "$testroot/wheelhouse"
python scripts/package_print_agent.py --output "$testroot/candidate.zip"
unzip -q "$testroot/candidate.zip" -d "$testroot/package"
cp scripts/tests/{windows_print_acceptance,linux_print_systemd_acceptance}.py "$testroot/fixture/"
sudo useradd --create-home --shell /bin/bash "$user"
uid="$(id -u "$user")"
sudo loginctl enable-linger "$user"
sudo systemctl start "user@$uid.service"
for i in {1..20}; do
  [[ -S "/run/user/$uid/bus" ]] && break
  sleep 1
done
[[ -S "/run/user/$uid/bus" ]]
sudo --user "$user" --set-home env \
  XDG_RUNTIME_DIR="/run/user/$uid" \
  DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/$uid/bus" \
  KOMA_PRINT_EPHEMERAL_SYSTEMD_TEST=1 \
  PIP_NO_INDEX=1 PIP_FIND_LINKS="$testroot/wheelhouse" \
  "$(command -v python)" -u "$testroot/fixture/linux_print_systemd_acceptance.py" "$testroot/package/print-agent"
