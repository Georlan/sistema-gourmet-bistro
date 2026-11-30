#!/usr/bin/env bash
# GitHub Actions only. Real Android package manager in an isolated emulator, no restaurant credentials.
set -euo pipefail
[[ "${GITHUB_ACTIONS:-}" == true ]]
work="$(mktemp -d)"
adb_bin="$ANDROID_HOME/platform-tools/adb"
test -x "$adb_bin"
serial=emulator-5554
emulator_pid=
cleanup() {
  local rc=$?
  if [[ "$rc" != 0 ]]; then
    "$adb_bin" devices -l || true
    [[ ! -f "$work/emulator.log" ]] || tail -150 "$work/emulator.log"
  fi
  "$adb_bin" -s "$serial" emu kill >/dev/null 2>&1 || true
  [[ -z "$emulator_pid" ]] || kill "$emulator_pid" 2>/dev/null || true
  rm -rf -- "$work"
}
trap cleanup EXIT
prior=android-prior/print-android/app/build/outputs/apk/debug/app-debug.apk
candidate=print-android/app/build/outputs/apk/debug/app-debug.apk
tools="$ANDROID_HOME/build-tools/36.0.0"
package=br.com.koma.print.app
read_code() { "$tools/aapt2" dump badging "$1" | sed -nE "s/^package: name='$package' versionCode='([0-9]+)'.*/\1/p"; }
old="$(read_code "$prior")"
new="$(read_code "$candidate")"
[[ "$old" =~ ^[0-9]+$ && "$new" =~ ^[0-9]+$ && "$new" -gt "$old" ]]
read_cert() { "$tools/apksigner" verify --print-certs "$1" | sed -n 's/Signer #1 certificate SHA-256 digest: //p'; }
cert="$(read_cert "$prior")"
[[ "${#cert}" == 64 && "$cert" == "$(read_cert "$candidate")" ]]
# Both Java AvdManager and the emulator must resolve the same disposable AVD home.
unset ANDROID_SDK_HOME
export ANDROID_USER_HOME="$work/android-home"
export ANDROID_AVD_HOME="$ANDROID_USER_HOME/avd"
mkdir -p "$ANDROID_AVD_HOME"
printf 'no\n' | "$ANDROID_HOME/cmdline-tools/latest/bin/avdmanager" create avd -n koma-print-lab \
  -k 'system-images;android-35;google_apis;x86_64' -p "$ANDROID_AVD_HOME/koma-print-lab.avd" --force
emulator_bin="$ANDROID_HOME/emulator/emulator"
if ! "$emulator_bin" -list-avds | grep -Fx 'koma-print-lab'; then
  echo "AVD not registered under the isolated Android user home"
  find "$ANDROID_USER_HOME" -maxdepth 3 -type f
  exit 1
fi
"$emulator_bin" -accel-check
"$adb_bin" start-server
"$emulator_bin" -avd koma-print-lab -port 5554 -no-window -no-audio -no-snapshot -no-boot-anim -gpu swiftshader -cores 2 -memory 2048 >"$work/emulator.log" 2>&1 &
emulator_pid=$!
adbcmd() { "$adb_bin" -s "$serial" "$@"; }
ready=0
for _ in {1..120}; do
  kill -0 "$emulator_pid" || break
  if [[ "$(timeout 5 "$adb_bin" -s "$serial" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r' || true)" == 1 ]]; then
    ready=1
    break
  fi
  sleep 2
done
[[ "$ready" == 1 ]] || { echo "Android emulator did not boot"; exit 1; }
# Never launch against production. Stored preferences and journal are QA sentinels and keep auto-start disabled.
adbcmd shell cmd connectivity airplane-mode enable
adbcmd install -t "$prior"
adbcmd shell am start -W -n "$package/.MainActivity"
old_pid="$(adbcmd shell pidof "$package" | tr -d '\r')"
[[ "$old_pid" =~ ^[0-9]+$ ]]
adbcmd shell "run-as $package mkdir -p shared_prefs files"
adbcmd shell "run-as $package sh -c 'printf %s qa-journal > files/koma_print_journal.properties'"
adbcmd shell "run-as $package sh -c 'printf %s qa-binding > shared_prefs/koma_print_android_prefs.xml'"
adbcmd install -t -r "$candidate"
new_pid="$(adbcmd shell pidof "$package" | tr -d '\r' || true)"
[[ "$new_pid" != "$old_pid" ]]
[[ "$(adbcmd shell "run-as $package cat files/koma_print_journal.properties")" == qa-journal ]]
[[ "$(adbcmd shell "run-as $package cat shared_prefs/koma_print_android_prefs.xml")" == qa-binding ]]
installed="$(adbcmd shell "dumpsys package $package" | grep -m1 'versionCode=' || true)"
[[ "$installed" == *"versionCode=$new "* ]]
if adbcmd install -t -r "$prior" >"$work/downgrade.log" 2>&1; then
  echo "Unexpected downgrade"; exit 1
fi
grep -q 'INSTALL_FAILED_VERSION_DOWNGRADE' "$work/downgrade.log"
password=ci-fixture-only
keytool -genkeypair -keystore "$work/other.p12" -storetype PKCS12 -storepass "$password" \
  -alias fixture -keyalg RSA -keysize 2048 -validity 2 -dname 'CN=KOMA incompatible fixture only'
"$tools/apksigner" sign --ks "$work/other.p12" --ks-key-alias fixture --ks-pass "pass:$password" \
  --out "$work/other.apk" "$candidate"
if adbcmd install -t -r "$work/other.apk" >"$work/wrong-signer.log" 2>&1; then
  echo "Unexpected signer replacement"; exit 1
fi
grep -q 'INSTALL_FAILED_UPDATE_INCOMPATIBLE' "$work/wrong-signer.log"
[[ "$(adbcmd shell "run-as $package cat files/koma_print_journal.properties")" == qa-journal ]]
echo "PASS: Android package manager upgrades $old to $new in place, stops the old process, preserves binding and journal, rejects older versions and different signers. No physical printing."
