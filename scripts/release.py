"""Sign the accepted VeraFolio packages or verify a complete release directory."""

import argparse
import base64
import hashlib
import json
import re
import subprocess
import tempfile
import tomllib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
WEB = ROOT / "web"
NATIVE = WEB / "src-tauri"
MANIFEST = "VeraFolio-update.json"
CHECKSUMS = "SHA256SUMS.txt"


def release_version() -> str:
    version = json.loads((WEB / "package.json").read_bytes())["version"]
    if not re.fullmatch(r"(0|[1-9][0-9]{0,8})(\.(0|[1-9][0-9]{0,8})){2}", version):
        raise ValueError("Expected a stable major.minor.patch version")
    versions = [
        json.loads((NATIVE / "tauri.conf.json").read_bytes())["version"],
        tomllib.loads((NATIVE / "Cargo.toml").read_text("utf-8"))["package"]["version"],
        tomllib.loads((ROOT / "pyproject.toml").read_text("utf-8"))["project"]["version"],
    ]
    for lock in (NATIVE / "Cargo.lock", ROOT / "uv.lock"):
        packages = tomllib.loads(lock.read_text("utf-8"))["package"]
        [local] = [pkg for pkg in packages if pkg["name"] == "verafolio"]
        versions.append(local["version"])
    if set(versions) != {version}:
        raise ValueError(f"Release versions disagree: {version}, {versions}")
    return version


def sha256(file: Path) -> str:
    with file.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path, help="Only packages accepted for publication")
    parser.add_argument("--sign", type=Path, metavar="KEY", help="Ed25519 private key outside the repository")
    args = parser.parse_args()
    directory = args.directory.resolve(strict=True)
    version = release_version()
    names = {
        "windows-x64-nsis": f"VeraFolio_{version}_x64-setup.exe",
        "windows-x64-msi": f"VeraFolio_{version}_x64_en-US.msi",
        "windows-x64-portable": "verafolio.exe",
        "linux-amd64": f"VeraFolio_{version}_amd64.deb",
        "macos-universal": f"VeraFolio_{version}_universal.dmg",
        "android-arm64": f"VeraFolio_{version}_android-arm64.apk",
        "web": f"VeraFolio_{version}_web.zip",
    }
    unexpected = {p.name for p in directory.iterdir()} - set(names.values()) - {MANIFEST, CHECKSUMS}
    if unexpected:
        raise ValueError(f"Unexpected release files: {sorted(unexpected)}")
    assets = {}
    for target, name in names.items():
        file = directory / name
        if file.is_symlink():
            raise ValueError(f"Symlink in release: {name}")
        if not file.exists():
            continue
        size = file.stat().st_size
        if not file.is_file() or not 0 < size <= 256 * 1024**2:
            raise ValueError(f"Invalid package: {name}")
        assets[target] = {"name": name, "size": size, "sha256": sha256(file)}
    if not assets:
        raise ValueError("No accepted packages found")
    payload = json.dumps({"version": version, "assets": assets}, separators=(",", ":"), sort_keys=True).encode()
    manifest = directory / MANIFEST
    sums = directory / CHECKSUMS
    if manifest.is_symlink() or sums.is_symlink():
        raise ValueError("Metadata must be regular files")
    with tempfile.TemporaryDirectory() as tmp:
        data = Path(tmp) / "payload"
        signature = Path(tmp) / "signature"
        public = Path(tmp) / "public.der"
        raw = base64.b64decode((NATIVE / "update.pub").read_bytes().strip(), validate=True)
        # OpenSSL expects SubjectPublicKeyInfo. The app stores only the Ed25519 key.
        public.write_bytes(bytes.fromhex("302a300506032b6570032100") + raw)
        data.write_bytes(payload)
        command = ["openssl", "pkeyutl", "-rawin", "-in", str(data)]
        if args.sign:
            key = args.sign.resolve(strict=True)
            if key.is_relative_to(ROOT) or key.is_relative_to(directory):
                raise ValueError("Keep signing keys outside the repository and release directory")
            subprocess.run(command + ["-sign", "-inkey", str(key), "-out", str(signature)], check=True)
        else:
            envelope = json.loads(manifest.read_bytes())
            if base64.b64decode(envelope["payload"], validate=True) != payload:
                raise ValueError("Signed release does not match the local packages and version")
            signature.write_bytes(base64.b64decode(envelope["signature"], validate=True))
        subprocess.run(
            command + ["-verify", "-pubin", "-keyform", "DER", "-inkey", str(public), "-sigfile", str(signature)],
            check=True,
        )
        if args.sign:
            envelope = {
                "payload": base64.b64encode(payload).decode(),
                "signature": base64.b64encode(signature.read_bytes()).decode(),
            }
            manifest.write_text(json.dumps(envelope, indent=2) + "\n", encoding="ascii", newline="\n")
    hashes = {asset["name"]: asset["sha256"] for asset in assets.values()}
    hashes[MANIFEST] = sha256(manifest)
    lines = "".join(f"{digest}  {name}\n" for name, digest in sorted(hashes.items()))
    if args.sign:
        sums.write_text(lines, encoding="ascii", newline="\n")
    elif sums.read_bytes() != lines.encode():
        raise ValueError("SHA256SUMS.txt does not match the signed release")
    print(f"Verified v{version}: {', '.join(assets)}")


if __name__ == "__main__":
    main()
