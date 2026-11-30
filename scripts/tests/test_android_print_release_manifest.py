from importlib.util import spec_from_file_location, module_from_spec
import json
from pathlib import Path
from subprocess import check_output
import pytest

SCRIPT = Path(__file__).resolve().parents[1] / "create_android_print_release_manifest.py"
SPEC = spec_from_file_location("android_release_manifest", SCRIPT)
mod = module_from_spec(SPEC)
SPEC.loader.exec_module(mod)

@pytest.mark.parametrize("bad", [None, "cert", "package", "debug", "downgrade"])
def test_manifest_refuses_non_release_or_unknown_signer(tmp_path, monkeypatch, bad):
    cert = "a" * 64
    apk = tmp_path / "KOMA-Print-Android.apk"
    apk.write_bytes(b"synthetic apk test")
    key = tmp_path / "test-only.pem"
    check_output(["openssl", "genpkey", "-algorithm", "RSA", "-pkeyopt", "rsa_keygen_bits:2048", "-out", key], stderr=-1)
    def fake(cmd, *args, **kwargs):
        if Path(cmd[0]).name == "apksigner":
            return "Signer #1 certificate SHA-256 digest: " + ("b" * 64 if bad == "cert" else cert)
        if Path(cmd[0]).name == "aapt2":
            package = "other.app" if bad == "package" else "br.com.koma.print.app"
            debug = "\napplication-debuggable" if bad == "debug" else ""
            code = 3 if bad == "downgrade" else 4
            return f"package: name='{package}' versionCode='{code}' versionName='1.3.0'\n" + debug
        return check_output(cmd, *args, **kwargs)
    monkeypatch.setattr(mod.subprocess, "check_output", fake)
    if bad:
        with pytest.raises(ValueError):
            mod.create_manifest(apk, tmp_path, cert, "b" * 40, key)
    else:
        result = mod.create_manifest(apk, tmp_path, cert, "b" * 40, key)
        assert json.loads(result["payload"])["tag"] == "print-android-4-bbbbbbbbbbbb"
        assert result["signature"]
