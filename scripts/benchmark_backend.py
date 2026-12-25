"""Run with uv run --frozen --with psutil==7.2.2 scripts/benchmark_backend.py."""

import asyncio
import json
import math
import os
import platform
import random
import secrets
import subprocess
import threading
import time
import tracemalloc
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from uuid import UUID

import httpx
import psutil
import psycopg
import pymupdf
from sqlalchemy import text

from verafolio.main import create_app
from verafolio.sync import SyncEnvelope, merge_sync


PAGES = 1000
QUERIES = 200
DEVICES = 8
ROUNDS = 2000
IMAGE = "pgvector/pgvector:pg17@sha256:5b07d56d9dff59b4dcfa6bb385f1870c9c4a2f30389bab4444e8d361e0739061"


@contextmanager
def database():
    password = secrets.token_hex(16)
    container = subprocess.check_output([
        "docker", "run", "-d", "--rm", "-p", "127.0.0.1::5432",
        "-e", f"POSTGRES_PASSWORD={password}", IMAGE,
    ], text=True).strip()
    try:
        address = subprocess.check_output(["docker", "port", container, "5432"], text=True).strip()
        url = f"postgresql://postgres:{password}@{address}/postgres"
        deadline = time.monotonic() + 60
        while True:
            try:
                with psycopg.connect(url, connect_timeout=2):
                    break
            except psycopg.OperationalError:
                if time.monotonic() >= deadline:
                    raise
                time.sleep(0.5)
        yield url
    finally:
        subprocess.run(["docker", "rm", "-f", container], check=True, stdout=subprocess.DEVNULL)


def lesson(number):
    topic = ("queue", "stack", "tree", "graph")[number % 4]
    return f"{topic} example case{number:04d}"


def textbook():
    with pymupdf.open() as pdf:
        for number in range(1, PAGES + 1):
            title = lesson(number)
            body = [title] + [
                f"Step {step} in {title}: visit node {number + step} and record its value."
                for step in range(1, 9)
            ]
            pdf.new_page().insert_text((50, 60), "\n".join(body))
        return pdf.tobytes(no_new_id=True)


async def ingest(vault, space):
    pdf = textbook()
    process = psutil.Process()
    samples = [process.memory_info().rss]
    done = threading.Event()

    def sample():
        while not done.wait(0.01):
            samples.append(process.memory_info().rss)

    sampler = threading.Thread(target=sample)
    sampler.start()
    tracemalloc.start()
    start = time.perf_counter()
    try:
        document = await vault.ingest(space, "lessons.pdf", pdf)
        elapsed = time.perf_counter() - start
        peak = tracemalloc.get_traced_memory()[1]
        samples.append(process.memory_info().rss)
    finally:
        tracemalloc.stop()
        done.set()
        sampler.join()
    async with vault.engine.connect() as db:
        postgres, vector, vectors = (await db.execute(text("""
            SELECT current_setting('server_version'), extversion,
                   (SELECT count(*) FROM chunk_vectors WHERE space_id=:space)
            FROM pg_extension WHERE extname='vector'
        """), {"space": space})).one()
    if document.page_count != PAGES or document.scan_pages or vectors != document.indexed_chunks or vectors < PAGES:
        raise RuntimeError("Incomplete PDF text or vector index")
    return dict(postgres=postgres, pgvector=vector, pages=PAGES, vectors=vectors,
                pdf_bytes=len(pdf), seconds=elapsed, rss_start_mib=samples[0] / 2**20,
                rss_peak_mib=max(samples) / 2**20, traced_peak_mib=peak / 2**20)


async def search(vault, space, concurrency):
    async def query(number):
        prompt = lesson(number)
        start = time.perf_counter()
        hits = await vault.search(space, prompt, local_only=True)
        latency = (time.perf_counter() - start) * 1000
        if not any(hit.page == number for hit in hits):
            raise RuntimeError(f"Missing target page {number}")
        return latency

    await asyncio.gather(*(query(i + 1) for i in range(concurrency)))
    targets = iter(random.Random(42).sample(range(1, PAGES + 1), QUERIES))
    latencies = []

    async def worker():
        for number in targets:
            latencies.append(await query(number))

    start = time.perf_counter()
    await asyncio.gather(*(worker() for _ in range(concurrency)))
    elapsed = time.perf_counter() - start
    latencies.sort()
    return dict(concurrency=concurrency, queries=len(latencies), qps=len(latencies) / elapsed,
                **{f"p{p}_ms": latencies[math.ceil(p * len(latencies) / 100) - 1]
                   for p in (50, 95, 99)})


def sync():
    # Build the reference independently in HLC order, with tied clocks and descending event IDs.
    expected = []
    for tick in range(ROUNDS):
        for device in range(1, DEVICES + 1):
            delete = (tick + device) % 7 == 0
            expected.append(SyncEnvelope(
                space_id=UUID(int=100), device_id=UUID(int=device),
                event_id=UUID(int=ROUNDS * DEVICES - len(expected)),
                hlc=(1700000000000 + tick // 4, tick % 4),
                entity_kind="session", entity_id="brief_muted",
                op="delete" if delete else "put",
                payload={} if delete else {"value": bool(device % 2)}, blob_hashes=[],
            ))
    replicas = []
    for device in range(DEVICES):
        events = expected + expected[::10]
        random.Random(device).shuffle(events)
        replicas.append(events)

    barrier = threading.Barrier(DEVICES)

    def merge(events):
        barrier.wait()
        return merge_sync(events)

    with ThreadPoolExecutor(max_workers=DEVICES) as pool:
        start = time.perf_counter()
        merged = list(pool.map(merge, replicas))
        elapsed = time.perf_counter() - start
    for result in merged:
        if result != expected or merge_sync(result + result) != expected:
            raise RuntimeError("Sync log diverged or replay was not idempotent")
    return dict(devices=DEVICES, inputs_per_device=len(replicas[0]), unique_per_device=len(expected),
                seconds=elapsed, inputs_per_second=DEVICES * len(replicas[0]) / elapsed,
                converged_and_idempotent=len(merged))


async def benchmark(url):
    os.environ.pop("VERAFOLIO_RERANK_MODEL", None)
    app = create_app(url)
    async with app.router.lifespan_context(app):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            response = await client.post("/api/spaces", json={"subject": "CS", "chapter": "Structures"})
            space = UUID(response.raise_for_status().json()["id"])
        vault = app.state.vault
        return {
            "platform": platform.platform(), "python": platform.python_version(),
            "ingest": await ingest(vault, space),
            "search": [await search(vault, space, n) for n in (1, 8)],
        }


if __name__ == "__main__":
    with database() as url:
        report = asyncio.run(benchmark(url), loop_factory=asyncio.SelectorEventLoop)
    report["sync"] = sync()
    print(json.dumps(report, indent=2))
