"""Offline Hub benchmark. Preload pgvector/pgvector:pg17 before running."""

import argparse
import asyncio
import json
import math
import os
import platform
import secrets
import subprocess
import sys
import time
import tracemalloc
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from random import Random
from time import perf_counter
from uuid import UUID

import psycopg
import pymupdf
from httpx import ASGITransport, AsyncClient
from sqlalchemy import text

from verafolio.main import create_app
from verafolio.sync import SyncEnvelope, merge_sync

PAGES = 1000
WORKERS = 4
MIB = 1024**2


@contextmanager
def database():
    password = secrets.token_hex(16)
    container = subprocess.check_output([
        "docker", "run", "--pull=never", "--rm", "-d", "-p", "127.0.0.1::5432",
        "-e", "POSTGRES_PASSWORD", "pgvector/pgvector:pg17",
    ], env={**os.environ, "POSTGRES_PASSWORD": password}, text=True).strip()
    try:
        address = subprocess.check_output(["docker", "port", container, "5432"], text=True).strip()
        url = f"postgresql://postgres:{password}@{address}/postgres"
        deadline = perf_counter() + 60
        while True:
            try:
                with psycopg.connect(url, connect_timeout=2):
                    break
            except psycopg.OperationalError:
                if perf_counter() >= deadline:
                    raise
                time.sleep(0.5)
        yield url
    finally:
        subprocess.run(["docker", "rm", "-f", "-v", container], check=True, stdout=subprocess.DEVNULL)


def peak_rss_mib():
    if sys.platform == "win32":
        import ctypes as ct

        class ProcessMemoryCounters(ct.Structure):
            _fields_ = [
                ("size", ct.c_ulong), ("faults", ct.c_ulong),
                ("peak_working_set", ct.c_size_t), ("other", ct.c_size_t * 7),
            ]

        counters = ProcessMemoryCounters()
        counters.size = ct.sizeof(counters)
        process = ct.windll.kernel32.GetCurrentProcess
        process.restype = ct.c_void_p
        if not ct.windll.psapi.GetProcessMemoryInfo(
            ct.c_void_p(process()), ct.byref(counters), counters.size
        ):
            raise ct.WinError()
        return round(counters.peak_working_set / MIB, 2)

    import resource

    peak = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    return round(peak / (MIB if sys.platform == "darwin" else 1024), 2)


def lecture():
    with pymupdf.open() as pdf:
        for number in range(1, PAGES + 1):
            page = pdf.new_page()
            page.insert_text((40, 70), (
                f"queue{number:04d} FIFO circular buffer\n"
                "Enqueue writes at the tail and dequeue reads from the head.\n"
                "Reserve one empty slot to distinguish a full queue from an empty queue."
            ))
        return pdf.tobytes()


async def searches(vault, space, document):
    async def worker(index, count):
        times = []
        for offset in range(count):
            page = 1 + (offset * WORKERS + index) * 97 % PAGES
            query = f"queue{page:04d} FIFO"
            start = perf_counter()
            hits = await vault.search(space, query, local_only=True)
            times.append((perf_counter() - start) * 1000)
            if not any(hit.document_id == document and hit.page == page for hit in hits):
                raise RuntimeError(f"Missing target page {page} in top five")
        return times

    await asyncio.gather(*(worker(i, 1) for i in range(WORKERS)))
    start = perf_counter()
    batches = await asyncio.gather(*(worker(i, 50) for i in range(WORKERS)))
    elapsed = perf_counter() - start
    times = sorted(t for batch in batches for t in batch)
    return {
        "workers": WORKERS, "hits_at_5": len(times), "qps": round(len(times) / elapsed, 2),
        "ms": {f"p{p}": round(times[math.ceil(len(times) * p / 100) - 1], 2) for p in (50, 95, 99)},
    }


async def benchmark(url, trace):
    os.environ.pop("VERAFOLIO_RERANK_MODEL", None)
    app = create_app(url)
    async with app.router.lifespan_context(app):
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://local") as client:
            response = await client.post("/api/spaces", json={"subject": "Algorithms", "chapter": "FIFO"})
            space = UUID(response.raise_for_status().json()["id"])
        vault = app.state.vault
        pdf = lecture()
        result = {"python": platform.python_version(), "os": platform.platform(), "pdf_bytes": len(pdf)}
        result["prior_peak_mib"] = peak_rss_mib()
        if trace:
            tracemalloc.start()
        start = perf_counter()
        document = await vault.ingest(space, "queue.pdf", pdf)
        result["ingest_ms"] = round((perf_counter() - start) * 1000, 2)
        result["peak_rss_mib"] = peak_rss_mib()
        if trace:
            result["traced_peak_mib"] = round(tracemalloc.get_traced_memory()[1] / MIB, 2)
            tracemalloc.stop()
        async with vault.engine.connect() as db:
            result["postgres"], result["pgvector"] = (await db.execute(text(
                "SELECT current_setting('server_version'), extversion FROM pg_extension WHERE extname='vector'"
            ))).one()
            result["vectors"] = await db.scalar(text("SELECT count(*) FROM chunk_vectors"))
        result["pages"] = document.page_count
        result["chunks"] = document.indexed_chunks
        if (document.page_count != PAGES or document.scan_pages or
                document.indexed_chunks != PAGES * 3 or result["vectors"] != document.indexed_chunks):
            raise RuntimeError(f"Incomplete import: {result}")
        if not trace:
            result["search"] = await searches(vault, space, document.id)
        return result


def sync_benchmark():
    # Generate in canonical order so the expected result needs no second merge implementation.
    events = [
        SyncEnvelope(
            event_id=UUID(int=(2500 - tick) * WORKERS - device + 1),
            space_id=UUID(int=10001), device_id=UUID(int=device),
            hlc=divmod(tick, 10), entity_kind="session", entity_id="brief_muted",
            op="put", payload={"value": bool((tick + device) % 2)}, blob_hashes=[],
        )
        for tick in range(2500)
        for device in range(1, WORKERS + 1)
    ]
    retries = [event.model_copy(deep=True) for event in Random(42).sample(events, len(events) // 10)]
    inboxes = []
    for seed in range(WORKERS):
        inbox = events + retries
        Random(seed).shuffle(inbox)
        inboxes.append(inbox)

    rounds = 10
    with ThreadPoolExecutor(max_workers=WORKERS) as pool:
        list(pool.map(merge_sync, inboxes))
        start = perf_counter()
        results = list(pool.map(merge_sync, inboxes * rounds))
        elapsed = perf_counter() - start
    if any(result != events for result in results) or merge_sync(events + events) != events:
        raise RuntimeError("Replica order, deduplication or replay mismatch")
    conflict = events[0].model_copy(update={"payload": {"value": False}})
    try:
        merge_sync([events[0], conflict])
    except ValueError as error:
        if str(error) != "Conflicting sync event":
            raise
    else:
        raise RuntimeError("Conflicting event ID accepted")
    inputs = len(inboxes[0]) * len(results)
    return {
        "devices": WORKERS, "merges": len(results), "inputs": inputs,
        "unique_per_merge": len(events), "elapsed_ms": round(elapsed * 1000, 2),
        "inputs_per_second": round(inputs / elapsed),
        "converged": True, "idempotent": True, "conflict_rejected": True,
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--trace", action="store_true", help="Only profile allocations during ingest")
    mode.add_argument("--sync-only", action="store_true", help="Skip Docker and run only event merging")
    args = parser.parse_args()
    report = {}
    if not args.sync_only:
        with database() as url:
            report = asyncio.run(benchmark(url, args.trace), loop_factory=asyncio.SelectorEventLoop)
    if not args.trace:
        report["sync"] = sync_benchmark()
    print(json.dumps(report, indent=2))
