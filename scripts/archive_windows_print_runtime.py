#!/usr/bin/env python3
"""Archive the Windows runtime built from the verified PSF installer; no user files."""
import argparse
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

MAIN = {"python.exe", "pythonw.exe", "python3.dll", "python314.dll", "LICENSE.txt"}
DIRS = {"Lib", "DLLs"}
EXCLUDE = {"__pycache__", "site-packages", "test", "tests"}

def build_runtime(source: Path, output: Path):
    selected = []
    for path in source.iterdir():
        if path.name in MAIN or path.name.lower().startswith("vcruntime"):
            if path.is_file() and not path.is_symlink():
                selected.append(path)
        elif path.name in DIRS and path.is_dir() and not path.is_symlink():
            selected.extend(p for p in path.rglob("*") if p.is_file() and not p.is_symlink()
                and not (set(p.relative_to(source).parts) & EXCLUDE)
                and p.suffix.lower() not in {".pyc", ".pyo"})
    names = {p.relative_to(source).as_posix() for p in selected}
    if not (MAIN | {"Lib/venv/__init__.py", "Lib/encodings/__init__.py", "vcruntime140.dll"}) <= names:
        raise ValueError("Verified runtime is incomplete")
    if not any(n.startswith("Lib/ensurepip/_bundled/") and n.endswith(".whl") for n in names):
        raise ValueError("Offline venv bootstrap wheel is missing")
    with ZipFile(output, "w") as z:
        for path in sorted(selected):
            name = path.relative_to(source).as_posix()
            info = ZipInfo(name, date_time=(2026, 1, 1, 0, 0, 0))
            z.writestr(info, path.read_bytes(), compress_type=ZIP_DEFLATED, compresslevel=7)

if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("source", type=Path)
    p.add_argument("output", type=Path)
    a = p.parse_args()
    build_runtime(a.source, a.output)
