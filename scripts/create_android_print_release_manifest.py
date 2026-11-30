#!/usr/bin/env python3
"""Bind verified APK identity, signer, digest, version and reviewed source. Does not publish."""
import argparse
import base64
import hashlib
import json
from pathlib import Path
import re
import subprocess

def create_manifest(apk: Path, android_tools: Path, certificate: str, source: str, key: Path):
    if apk.name != "KOMA-Print-Android.apk":
        raise ValueError("Unexpected APK filename")
    if not re.fullmatch(r"[0-9a-f]{64}", certificate) or not re.fullmatch(r"[0-9a-f]{40}", source):
        raise ValueError("Expected canonical fingerprint and source commit")
    certs = subprocess.check_output([android_tools / "apksigner", "verify", "--print-certs", apk], text=True)
    found = re.findall(r"Signer #\d+ certificate SHA-256 digest: ([0-9a-f]+)", certs)
    if found != [certificate]:
        raise ValueError("APK signer does not match approved release certificate")
    badging = subprocess.check_output([android_tools / "aapt2", "dump", "badging", apk], text=True)
    matched = re.search(r"^package: name='br\.com\.koma\.print\.app' versionCode='([1-9]\d*)' versionName='([0-9]+\.[0-9]+\.[0-9]+)'", badging, re.M)
    if not matched or "application-debuggable" in badging or not 4 <= int(matched[1]) <= 2100000000:
        raise ValueError("APK identity/version invalid or debug build")
    check = subprocess.check_output(["openssl", "rsa", "-in", key, "-text", "-noout"])
    bits = re.search(rb"Private-Key: \((\d+) bit", check)
    if not bits or int(bits[1]) < 2048:
        raise ValueError("RSA metadata key must be at least 2048 bits")
    code, version = int(matched[1]), matched[2]
    payload = json.dumps({"repository": "Georlan/koma-print-distribution", "asset": apk.name,
                          "package": "br.com.koma.print.app", "version": version, "version_code": code,
                          "tag": f"print-android-{code}-{source[:12]}", "source_sha": source,
                          "certificate_sha256": certificate, "sha256": hashlib.sha256(apk.read_bytes()).hexdigest()},
                         separators=(",", ":"))
    signed = subprocess.check_output(["openssl", "dgst", "-sha256", "-sign", key], input=payload.encode())
    return {"payload": payload, "signature": base64.b64encode(signed).decode()}

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("apk", "android-tools", "key", "output"):
        parser.add_argument("--" + name, required=True, type=Path)
    parser.add_argument("--certificate", required=True)
    parser.add_argument("--source", required=True)
    args = parser.parse_args()
    args.output.write_text(json.dumps(create_manifest(args.apk, args.android_tools, args.certificate, args.source, args.key)) + "\n")
