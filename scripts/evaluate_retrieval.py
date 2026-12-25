"""Fetch the pinned public bank once, then run the Node ranking experiment."""

import hashlib
import json
import os
import re
import subprocess
from pathlib import Path
from urllib.request import urlopen
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / "web/.vite/retrieval"
BANK = "VeraFolio-11408-MD-v2.zip"
URL = f"https://github.com/Koala-No/VeraFolio/releases/download/bank-11408-v2.0/{BANK}"
SHA256 = "34e6dec5b90c7b57457e8a72a26aeef54e9fd17eea319ba652cfef7cc4c0dead"


def load_questions():
    path = Path(os.getenv("VERAFOLIO_BANK", OUTPUT / BANK))
    if not path.exists() and "VERAFOLIO_BANK" not in os.environ:
        with urlopen(URL, timeout=60) as response:
            archive = response.read()
        if hashlib.sha256(archive).hexdigest() != SHA256:
            raise ValueError("Unexpected bank download")
        path.write_bytes(archive)
    if hashlib.sha256(path.read_bytes()).hexdigest() != SHA256:
        raise ValueError(f"Unexpected bank SHA-256: {path}")
    questions = []
    with ZipFile(path) as bank:
        for year in (2009, 2014, 2020, 2024):
            for number in range(1, 41):
                name = f"DeepTutor-v2/DS/DS-{year}/q{number:03}.md"
                markdown = bank.read(name).decode("utf-8")
                stem = re.search(r"^## 题目\s+([\s\S]+?)^## ", markdown, re.M)
                if not stem or not stem[1].strip():
                    raise ValueError(f"Missing stem: {name}")
                questions.append({"id": f"{year}/{number}", "text": " ".join(stem[1].split())})
    return questions


if __name__ == "__main__":
    OUTPUT.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        ["node", ROOT / "web/tests/evaluate-retrieval.mjs"],
        cwd=OUTPUT,
        input=json.dumps(load_questions()).encode(),
        check=True,
    )
