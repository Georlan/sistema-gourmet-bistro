"""O pacote privado nao deve incluir codigo do backend, testes ou credenciais."""
from pathlib import Path
import subprocess
import sys
from zipfile import ZipFile

import pytest

ROOT = Path(__file__).resolve().parents[2]


def test_print_distribution_allowlist(tmp_path):
    output = tmp_path / "KOMA-print-agent.zip"
    subprocess.run(
        [sys.executable, str(ROOT / "scripts/package_print_agent.py"), "--output", str(output)],
        check=True,
        capture_output=True,
        text=True,
    )
    with ZipFile(output) as archive:
        names = set(archive.namelist())
        assert len(names) == len(archive.namelist())
        assert archive.testzip() is None

    expected = {
        "LICENSE",
        "INSTALAR-KOMA-WINDOWS.cmd",
        "ATUALIZAR-KOMA-WINDOWS.cmd",
        "DESINSTALAR-KOMA-WINDOWS.cmd",
        "VERIFICAR-KOMA-WINDOWS.cmd",
        "print-agent/main.py",
        "print-agent/install-windows.ps1",
        "print-agent/install-linux.sh",
        "print-agent/check-windows.ps1",
        "print-agent/koma-print-launcher.sh",
        "print-agent/linux_activation.py",
        "print-agent/hardware_preflight.py",
        "print-agent/requirements.txt",
        "print-agent/constraints.txt",
        "print-agent/adapters/windows.py",
        "print-agent/adapters/linux.py",
    }
    assert expected <= names
    assert all(
        name in expected
        or name.startswith("print-agent/")
        and not name.startswith("print-agent/tests/")
        and (name.endswith((".py", ".ps1", ".sh")) or name in {
            "print-agent/README.md", "print-agent/requirements.txt",
            "print-agent/constraints.txt",
        })
        for name in names
    )
    assert not any(
        name.startswith(("backend/", "src/", ".github/", "scripts/"))
        or name.endswith((".env", ".key", ".pem", ".pfx", "credentials.json", "config.json"))
        for name in names
    )


def test_installers_do_not_require_public_repository():
    for installer in ("print-agent/install-windows.ps1", "print-agent/install-linux.sh"):
        text = (ROOT / installer).read_text(encoding="utf-8")
        assert "github.com/Georlan/sistema-gourmet-bistro" not in text
        assert "raw.githubusercontent.com" not in text
        assert "Pacote local do KOMA Print Agent" in text


def test_manifest_is_explicit_and_zip_deterministic(tmp_path):
    """Novos .py, .sh ou .ps1 nunca podem entrar automaticamente numa release."""
    import runpy

    manifest = runpy.run_path(str(ROOT / "scripts/package_print_agent.py"))
    approved = {
        *manifest["ROOT_FILES"],
        *(f"print-agent/{name}" for name in manifest["AGENT_FILES"]),
        *(f"print-agent/adapters/{name}" for name in manifest["ADAPTER_FILES"]),
    }
    files = manifest["package_files"]()
    assert {path.relative_to(ROOT).as_posix() for path in files} == approved

    outputs = [tmp_path / "a.zip", tmp_path / "b.zip"]
    for path in outputs:
        manifest["build_bundle"](path)
    assert outputs[0].read_bytes() == outputs[1].read_bytes()
    with ZipFile(outputs[0]) as archive:
        assert set(archive.namelist()) == approved


def test_public_publisher_is_manual_and_never_pushes_private_source():
    publish = (ROOT / ".github/workflows/print-agent-public-release.yml").read_text(encoding="utf-8")
    assert "workflow_dispatch:" in publish
    assert "if: github.ref == 'refs/heads/main'" in publish
    assert "environment: print-agent-public-release" in publish
    assert "KOMA_PRINT_AGENT_DISTRIBUTION_TOKEN" in publish
    assert "KOMA_PRINT_AGENT_DISTRIBUTION_REPO" in publish
    assert "gh release create" in publish
    assert "dist/KOMA-print-agent.zip" in publish
    assert "dist/KOMA-print-agent.zip.sha256" in publish
    assert "gh api" in publish
    assert "github.com/Georlan/sistema-gourmet-bistro" not in publish
    assert "git push" not in publish


@pytest.mark.parametrize("newline", [b"\n", b"\r\n"], ids=["lf", "windows-crlf"])
def test_windows_release_manifest_binds_actual_bundle_to_version_and_source(tmp_path, newline):
    import base64
    import hashlib
    import json
    import runpy
    import shutil
    import pytest

    if not shutil.which("openssl"):
        pytest.skip("Requires openssl for test-only signing")
    bundle = tmp_path / "KOMA-print-agent.zip"
    runpy.run_path(str(ROOT / "scripts/package_print_agent.py"))["build_bundle"](bundle)
    repacked = tmp_path / "repacked.zip"
    api_path = "print-agent/api_client.py"
    with ZipFile(bundle) as source_bundle, ZipFile(repacked, "w") as checked_out_bundle:
        for item in source_bundle.infolist():
            data = source_bundle.read(item)
            if item.filename == api_path:
                data = newline.join(data.splitlines()) + newline
                assert b'AGENT_VERSION = "' in data and newline in data
            checked_out_bundle.writestr(item, data)
    repacked.replace(bundle)
    private = tmp_path / "test-signing.key"
    public = tmp_path / "test-signing-public.pem"
    subprocess.run(["openssl", "genpkey", "-algorithm", "RSA", "-pkeyopt", "rsa_keygen_bits:2048", "-out", str(private)],
                   check=True, capture_output=True)
    subprocess.run(["openssl", "pkey", "-in", str(private), "-pubout", "-out", str(public)],
                   check=True, capture_output=True)
    create = runpy.run_path(str(ROOT / "scripts/create_print_release_manifest.py"))["create_manifest"]
    source = "b3364d032105438fb444f942a141a6eec59d25ba"
    envelope = create(bundle, "Georlan/test-distribution", "print-agent-123-b3364d032105", source, private)
    payload = json.loads(envelope["payload"])
    assert payload["sha256"] == hashlib.sha256(bundle.read_bytes()).hexdigest()
    assert payload["source_sha"] == source
    assert payload["asset"] == bundle.name
    with ZipFile(bundle) as archive:
        assert f'AGENT_VERSION = "{payload["version"]}"' in archive.read("print-agent/api_client.py").decode()
    signature = tmp_path / "signature.bin"
    signature.write_bytes(base64.b64decode(envelope["signature"]))
    result = subprocess.run(["openssl", "dgst", "-sha256", "-verify", str(public), "-signature", str(signature)],
                            input=envelope["payload"].encode(), capture_output=True)
    assert result.returncode == 0
    altered = subprocess.run(["openssl", "dgst", "-sha256", "-verify", str(public), "-signature", str(signature)],
                             input=(envelope["payload"] + " ").encode(), capture_output=True)
    assert altered.returncode != 0
    with pytest.raises(ValueError):
        create(bundle, "Georlan/sistema-gourmet-bistro", "print-agent-123-b3364d032105", source, private)
    with pytest.raises(ValueError):
        create(bundle, "Georlan/test-distribution", "print-agent-123-deadbeefdead", source, private)


def test_windows_bootstrap_is_explicit_and_hash_checked(tmp_path):
    import hashlib
    import runpy
    import pytest

    stage = tmp_path / "bootstrap"
    wheels = stage / "wheels"
    wheels.mkdir(parents=True)
    runtime = stage / "runtime.zip"
    runtime.write_bytes(b"fixture only")
    check = stage / "runtime.sha256"
    check.write_text(hashlib.sha256(runtime.read_bytes()).hexdigest())
    (stage / "requirements.lock").write_text("# fixture")
    for name in ("certifi", "charset_normalizer", "idna", "requests", "urllib3"):
        (wheels / f"{name}-1.0-py3-none-any.whl").touch()
    (wheels / "pywin32-312-cp314-cp314-win_amd64.whl").touch()
    tools = runpy.run_path(str(ROOT / "scripts/package_print_agent.py"))
    output = tmp_path / "official.zip"
    tools["build_bundle"](output, stage)
    with ZipFile(output) as z:
        assert z.testzip() is None
        files = [n for n in z.namelist() if n.startswith("print-agent/windows-bootstrap/")]
        assert len(files) == 9
    extra = wheels / "credential.txt"
    extra.touch()
    with pytest.raises(ValueError, match="Unexpected Windows wheel"):
        tools["build_bundle"](output, stage)
    extra.unlink()
    check.write_text("0" * 64)
    with pytest.raises(ValueError, match="runtime hash"):
        tools["build_bundle"](output, stage)
