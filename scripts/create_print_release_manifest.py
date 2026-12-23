#!/usr/bin/env python3
"""Generate signed release metadata on an authorized signing host; never publish."""
from __future__ import annotations

import argparse
import base64
import hashlib
import json
from pathlib import Path
import re
import subprocess
from zipfile import ZipFile


def create_manifest(bundle: Path, repository: str, tag: str, source_sha: str, signing_key: Path) -> dict:
    if bundle.name != "KOMA-print-agent.zip":
        raise ValueError("Expected official ZIP asset name")
    if not re.fullmatch(r"[A-Za-z0-9-]+/[A-Za-z0-9_.-]+", repository) or repository.lower() == "georlan/sistema-gourmet-bistro":
        raise ValueError("Use a separate distribution repository")
    if not re.fullmatch(r"[a-f0-9]{40}", source_sha) or not re.fullmatch(r"print-agent-[0-9]+-[a-f0-9]{12}", tag) or not tag.endswith(source_sha[:12]):
        raise ValueError("Release tag must identify source SHA")
    with ZipFile(bundle) as archive:
        if archive.testzip() is not None:
            raise ValueError("Corrupted package")
        # A Windows checkout can store CRLF in the ZIP; normalize only the
        # text used to parse the version, never the bytes bound by the digest.
        content = archive.read("print-agent/api_client.py").decode().replace("\r\n", "\n")
        match = re.search(r'^AGENT_VERSION = "(20\d{2}\.\d{2}\.\d{2}\.\d+)"$', content, re.MULTILINE)
        if not match:
            raise ValueError("Agent version unavailable")
    payload = json.dumps({
        "version": match.group(1),
        "source_sha": source_sha,
        "sha256": hashlib.sha256(bundle.read_bytes()).hexdigest(),
        "repository": repository,
        "tag": tag,
        "asset": bundle.name,
    }, separators=(",", ":"))
    public_key = subprocess.run(["openssl", "rsa", "-in", str(signing_key), "-pubout"],
                                capture_output=True, check=True).stdout
    public_info = subprocess.run(["openssl", "rsa", "-pubin", "-text", "-noout"],
                                 input=public_key, capture_output=True, check=True).stdout.decode()
    bits = re.search(r"Public-Key: \(\s*(\d+) bit\)", public_info)
    if not bits or int(bits.group(1)) < 2048:
        raise ValueError("Official RSA signing key must have at least 2048 bits")
    signature = subprocess.run(
        ["openssl", "dgst", "-sha256", "-sign", str(signing_key)],
        input=payload.encode(), capture_output=True, check=True,
    ).stdout
    return {"payload": payload, "signature": base64.b64encode(signature).decode("ascii")}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bundle", type=Path, required=True)
    parser.add_argument("--repository", required=True)
    parser.add_argument("--tag", required=True)
    parser.add_argument("--source-sha", required=True)
    parser.add_argument("--signing-key", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    envelope = create_manifest(args.bundle, args.repository, args.tag, args.source_sha, args.signing_key)
    args.output.write_text(json.dumps(envelope, separators=(",", ":")) + "\n", encoding="utf-8")
