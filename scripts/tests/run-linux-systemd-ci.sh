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
cp scripts/tests/{windows_print_acceptance,linux_print_acceptance,linux_print_systemd_acceptance}.py "$testroot/fixture/"
sudo useradd --create-home --shell /bin/bash "$user"
uid="$(id -u "$user")"
sudo loginctl enable-linger "$user"
sudo systemctl start "user@$uid.service"
export SYSTEMD_PAGER=cat
# Hosted runners need not install a general user D-Bus session. Reach the
# user manager through its own native private socket as the matching UID.
ready=0
for i in {1..20}; do
  if sudo --user "$user" --set-home env -u DBUS_SESSION_BUS_ADDRESS \
      XDG_RUNTIME_DIR="/run/user/$uid" systemctl --user show-environment >/dev/null 2>&1; then
    ready=1
    break
  fi
  sleep 1
done
if (( ! ready )); then
  echo "Native user manager unavailable; refusing to treat this as a passing test." >&2
  sudo systemctl status "user@$uid.service" --no-pager >&2 || true
  sudo ls -la "/run/user/$uid" "/run/user/$uid/systemd" >&2 || true
  exit 1
fi
sudo --user "$user" --set-home env -u DBUS_SESSION_BUS_ADDRESS \
  -u XDG_CONFIG_HOME -u XDG_DATA_HOME -u XDG_CACHE_HOME -u XDG_STATE_HOME \
  XDG_RUNTIME_DIR="/run/user/$uid" \
  KOMA_PRINT_EPHEMERAL_SYSTEMD_TEST=1 \
  PIP_NO_INDEX=1 PIP_FIND_LINKS="$testroot/wheelhouse" \
  "$(command -v python)" -u "$testroot/fixture/linux_print_systemd_acceptance.py" "$testroot/package/print-agent" "$@"
