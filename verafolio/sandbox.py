import json
import subprocess
import time
from abc import ABC, abstractmethod
from concurrent.futures import ThreadPoolExecutor
from typing import Annotated, Literal
from uuid import uuid4

from pydantic import BaseModel, Field, TypeAdapter

from verifier.runner import calculate


class TraceFrame(BaseModel, extra="forbid", strict=True, str_max_length=200):
    step: int
    line: int
    event: Literal["line", "return"]
    stack_vars: dict[str, str] = Field(max_length=64)
    array_slots: dict[str, Annotated[list[str], Field(max_length=64)]] = Field(max_length=32)
    heap_nodes: dict[str, str] = Field(max_length=32)
    pointer_edges: dict[str, str | None] = Field(max_length=128)


Frames = TypeAdapter(Annotated[list[TraceFrame], Field(min_length=1, max_length=128)])


class VerificationSandbox(ABC):
    def verify_variant(
        self, script: str | None, expected_answer: str, timeout_ms: int,
        *, diagnostics: list[str] | None = None,
    ) -> Literal["rule_verified", "unverified"]:
        def reject(reason: str) -> Literal["unverified"]:
            if diagnostics is not None:
                diagnostics.append(reason)
            return "unverified"

        if type(timeout_ms) is not int or timeout_ms <= 0:
            return reject("验算时间预算无效")
        if type(script) is not str or not 0 < len(script) <= 512 or not script.isascii():
            return reject("脚本须为 1 至 512 个 ASCII 字符")
        budget_ms = min(timeout_ms, 5000)
        deadline = time.monotonic_ns() + budget_ms * 1_000_000
        try:
            answer = self._run(script, budget_ms)
        except (ArithmeticError, SyntaxError, ValueError, OSError, subprocess.SubprocessError) as exc:
            return reject(type(exc).__name__)
        if time.monotonic_ns() >= deadline:
            return reject("验算超时")
        if answer != expected_answer:
            return reject("计算结果与所选答案文本不一致")
        return "rule_verified"

    def trace(
        self, language: str, source: str, inputs: list[int], max_steps=128, timeout_ms=8000
    ) -> list[TraceFrame]:
        raise OSError("Docker required")

    @abstractmethod
    def _run(self, script: str, timeout_ms: int) -> str: ...


class LocalDeterministicSandboxAdapter(VerificationSandbox):
    def _run(self, script: str, timeout_ms: int) -> str:
        return str(calculate(script))


class DockerSandboxAdapter(VerificationSandbox):
    def _run(self, script: str, timeout_ms: int) -> str:
        return self._execute(script.encode("ascii"), timeout_ms, []).decode("ascii").removesuffix("\n")

    def trace(self, language, source, inputs, max_steps=128, timeout_ms=8000):
        if type(max_steps) is not int or not 1 <= max_steps <= 128 or not 0 < timeout_ms <= 8000:
            raise ValueError("invalid trace budget")
        payload = json.dumps([language, source, inputs, max_steps]).encode()
        try:
            result = self._execute(payload, timeout_ms, [
                "--tmpfs=/tmp:rw,exec,nosuid,nodev,size=32m",
                "--workdir=/tmp", "--entrypoint=python",
            ], "-IB", "/trace.py")
        except subprocess.CalledProcessError as exc:
            if exc.returncode in (125, 126, 127):
                raise OSError("Docker unavailable") from exc
            raise ValueError("trace execution failed") from exc
        frames = Frames.validate_json(result)
        for i, frame in enumerate(frames, 1):
            if frame.step != i or i > max_steps or not 0 < frame.line <= source.count("\n") + 1:
                raise ValueError("invalid trace step")
            if any(t is not None and t not in frame.heap_nodes for t in frame.pointer_edges.values()):
                raise ValueError("unknown target")
        return frames

    def _execute(self, data, timeout_ms, options, *args):
        name = f"verafolio-verify-{uuid4().hex}"
        command = [
            "docker",
            "run",
            "--rm",
            "-i",
            "--init",
            "--name",
            name,
            "--pull=never",
            "--network=none",
            "--read-only",
            "--user=65534:65534",
            "--cap-drop=ALL",
            "--security-opt=no-new-privileges",
            "--cpus=0.5",
            "--memory=128m",
            "--memory-swap=128m",
            "--pids-limit=32",
            "--log-driver=none",
            "--ulimit=cpu=4:4",
            *options,
            "verafolio-verifier:2",
            *args,
        ]
        # A container can write arbitrary bytes to stdout even if its supervisor redirects the child.
        def exchange():
            proc.stdin.write(data)
            proc.stdin.close()
            output = proc.stdout.read(1_048_577)
            if len(output) > 1_048_576:
                raise ValueError("trace too large")
            if proc.wait():
                raise subprocess.CalledProcessError(proc.returncode, command)
            return output

        with ThreadPoolExecutor(1) as worker, subprocess.Popen(
            command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL
        ) as proc:
            try:
                return worker.submit(exchange).result(timeout_ms / 1000)
            except (TimeoutError, ValueError):
                proc.kill()
                # Killing the CLI leaves the container running until it exits.
                try:
                    subprocess.run(
                        ["docker", "rm", "--force", name], check=False,
                        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=2,
                    )
                except subprocess.TimeoutExpired as exc:
                    raise TimeoutError("Docker cleanup timed out") from exc
                raise
