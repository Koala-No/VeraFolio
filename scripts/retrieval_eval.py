"""Run the retrieval benchmark from a source checkout with Python and Node 24."""

import hashlib
import io
import json
import os
import re
import subprocess
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
REVISION = "daee97ff6b4ee78448b703549aa045e7b374d894"
BANK_URL = "https://github.com/Koala-No/VeraFolio/releases/download/bank-11408-v2.0/VeraFolio-11408-MD-v2.zip"


def download(url):
    with urllib.request.urlopen(url, timeout=90) as response:
        return response.read()


def verify(data, digest):
    if hashlib.sha256(data).hexdigest() != digest:
        raise ValueError(f"SHA-256 mismatch, expected {digest}")


def source(name, digest):
    path = f"web/src/{name}.ts"
    try:
        data = subprocess.check_output(
            ["git", "show", f"{REVISION}:{path}"], cwd=ROOT, stderr=subprocess.PIPE
        )
    except (FileNotFoundError, subprocess.CalledProcessError):
        data = download(f"https://raw.githubusercontent.com/Koala-No/VeraFolio/{REVISION}/{path}")
    verify(data, digest)
    return data.decode()


def stems():
    path = os.getenv("VERAFOLIO_BANK")
    data = Path(path).read_bytes() if path else download(BANK_URL)
    verify(data, "34e6dec5b90c7b57457e8a72a26aeef54e9fd17eea319ba652cfef7cc4c0dead")
    with zipfile.ZipFile(io.BytesIO(data)) as bank:
        for year in (2009, 2014, 2020, 2024):
            for number in range(1, 41):
                card = bank.read(f"DeepTutor-v2/DS/DS-{year}/q{number:03d}.md").decode()
                match = re.search(r"^## 题目\s+(.+?)^## ", card, re.M | re.S)
                if not match or not match[1].strip():
                    raise ValueError(f"Missing stem {year}/{number}")
                yield {"id": f"{year}/{number}", "text": " ".join(match[1].split())}


if __name__ == "__main__":
    inputs = {
        "questions": list(stems()),
        "retrieval": source("retrieval", "2184dfe5f95c39b9f8b36ca3c546c156c46899e2534c3c91ce3eb4be98b92a02"),
        "stores": source("vectorStores", "9491de3c5402f7cd2bb216490571671997dc456c7d1859c1a60f5bb7348d041c"),
    }
    subprocess.run(
        ["node", "web/tests/retrieval-eval.mjs"],
        cwd=ROOT,
        input=json.dumps(inputs).encode(),
        check=True,
    )
