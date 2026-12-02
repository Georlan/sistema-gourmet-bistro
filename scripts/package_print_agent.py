#!/usr/bin/env python3
"""Empacota somente arquivos aprovados do Print Agent, nunca a arvore do KOMA."""
from __future__ import annotations

import argparse
import hashlib
import re
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[1]
AGENT = ROOT / "print-agent"

# Manifesto fechado: arquivos novos NAO entram automaticamente no pacote publico.
ROOT_FILES = (
    "INSTALAR-KOMA-WINDOWS.cmd",
    "ATUALIZAR-KOMA-WINDOWS.cmd",
    "DESINSTALAR-KOMA-WINDOWS.cmd",
    "VERIFICAR-KOMA-WINDOWS.cmd",
    "LICENSE",
)
AGENT_FILES = (
    "README.md",
    "agent.py",
    "agent_runtime.py",
    "api_client.py",
    "check-windows.ps1",
    "config.py",
    "dispatcher.py",
    "endpoints.py",
    "hardware_preflight.py",
    "install-linux.sh",
    "install-windows.ps1",
    "journal.py",
    "linux_activation.py",
    "koma-print-launcher.ps1",
    "koma-print-launcher.sh",
    "main.py",
    "pairing.py",
    "printer_profiles.py",
    "remote_commands.py",
    "constraints.txt",
    "requirements.txt",
    "retry_budget.py",
    "simulator.py",
    "wake_listener.py",
    "worker.py",
)
ADAPTER_FILES = (
    "__init__.py",
    "base.py",
    "escpos.py",
    "file.py",
    "linux.py",
    "transports.py",
    "windows.py",
)


def package_files() -> list[Path]:
    files = [ROOT / name for name in ROOT_FILES]
    files.extend(AGENT / name for name in AGENT_FILES)
    files.extend(AGENT / "adapters" / name for name in ADAPTER_FILES)
    for path in files:
        if path.is_symlink() or not path.is_file():
            raise ValueError(f"Entrada ausente ou invalida: {path.relative_to(ROOT)}")
    return sorted(files, key=lambda path: path.relative_to(ROOT).as_posix())


def bootstrap_files(directory: Path) -> list[tuple[Path, str]]:
    names = {"runtime.zip", "runtime.sha256", "requirements.lock"}
    if {p.name for p in directory.iterdir()} != names | {"wheels"}:
        raise ValueError("Unexpected Windows bootstrap contents")
    runtime, expected = directory / "runtime.zip", directory / "runtime.sha256"
    if hashlib.sha256(runtime.read_bytes()).hexdigest() != expected.read_text().strip():
        raise ValueError("Windows runtime hash does not match")
    wheel_path = directory / "wheels"
    if wheel_path.is_symlink() or not wheel_path.is_dir():
        raise ValueError("Windows wheels missing")
    wheels = sorted(wheel_path.iterdir())
    allowed = {"certifi", "charset_normalizer", "idna", "pywin32", "requests", "urllib3"}
    found = set()
    for wheel in wheels:
        match = re.fullmatch(r"([a-z0-9_]+)-[0-9.]+-(?:py3-none-any|py2.py3-none-any|cp314-cp314-win_amd64)\.whl", wheel.name)
        if not match or match[1] not in allowed or match[1] in found:
            raise ValueError(f"Unexpected Windows wheel: {wheel.name}")
        found.add(match[1])
    if found != allowed:
        raise ValueError("Windows wheelhouse is incomplete")
    files = [*(directory / name for name in sorted(names)), *wheels]
    if any(p.is_symlink() or not p.is_file() for p in files):
        raise ValueError("Invalid Windows prerequisite entry")
    return [(p, f"print-agent/windows-bootstrap/{p.relative_to(directory).as_posix()}") for p in files]


def build_bundle(output: Path, windows_bootstrap: Path | None = None) -> str:
    files = [(path, path.relative_to(ROOT).as_posix()) for path in package_files()]
    if windows_bootstrap:
        files.extend(bootstrap_files(windows_bootstrap))
    output.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(output, "w", compression=ZIP_DEFLATED, compresslevel=9) as archive:
        for path, name in sorted(files, key=lambda row: row[1]):
            info = ZipInfo(name, date_time=(2026, 1, 1, 0, 0, 0))
            info.compress_type = ZIP_DEFLATED
            info.external_attr = (0o100644 << 16)
            archive.writestr(info, path.read_bytes(), compress_type=ZIP_DEFLATED, compresslevel=9)
    return hashlib.sha256(output.read_bytes()).hexdigest()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Empacotar o KOMA Print Agent para distribuicao")
    parser.add_argument("--output", type=Path, default=ROOT / "dist/KOMA-print-agent.zip")
    parser.add_argument('--windows-bootstrap', type=Path)
    args = parser.parse_args()
    digest = build_bundle(args.output, args.windows_bootstrap)
    print(f"Pacote: {args.output}")
    print(f"SHA256: {digest}")
