import hashlib
import json
import logging
import re
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from time import perf_counter
from typing import TypedDict

from fastapi import HTTPException
from langgraph.checkpoint.postgres.aio import AsyncPostgresSaver
from langgraph.checkpoint.serde.jsonplus import JsonPlusSerializer
from langgraph.graph import END, START, StateGraph
from langgraph.runtime import Runtime
from langgraph.types import Command, interrupt
from langsmith import tracing_context
from pydantic import BaseModel, Field, ValidationError
from sqlalchemy import text


class TutorState(TypedDict, total=False):
    operation: str
    batch_token: str
    submitted: bool
    retry_count: int
    trace: list[dict]
    retrieval: dict
    status: str


async def await_submission(state: TutorState):
    confirmed = interrupt({"batch_token": state["batch_token"]})
    if confirmed != state["batch_token"]:
        raise HTTPException(409, "测验已切换，请刷新")
    return {"submitted": True}


MATERIAL_TOKENS = 2048


def estimate(value):
    return (len(json.dumps(value, ensure_ascii=False).encode()) + 2) // 3


def budget_passages(hits):
    passages = []
    excerpts = []
    for hit in hits:
        passage = hit["passage"]
        if estimate([*excerpts, passage]) > MATERIAL_TOKENS:
            low, high = 0, len(passage)
            while low < high:
                mid = (low + high + 1) // 2
                if estimate([*excerpts, passage[:mid]]) <= MATERIAL_TOKENS:
                    low = mid
                else:
                    high = mid - 1
            if low:
                passages.append(dict(hit, passage=passage[:low], page_text=passage[:low]))
            break
        excerpts.append(passage)
        passages.append(hit)
    return passages


class Anchor(BaseModel, extra="forbid", strict=True):
    id: int = Field(ge=1)
    quote: str = Field(min_length=1)


class Answer(BaseModel, extra="forbid", strict=True):
    answer: str = Field(min_length=1, pattern=r"\S")
    citations: list[Anchor] = Field(min_length=1)


@dataclass
class Generation:
    # Request-local buffers never enter Postgres or tracing.
    retrieve: Callable[[], Awaitable[list[dict]]]
    generate: Callable[[list[dict], str], Awaitable[list[str]]]
    verify: Callable[[str], Awaitable[str]] | None
    passages: list[dict] = field(default_factory=list)
    chunks: list[str] = field(default_factory=list)
    citations: list[dict] = field(default_factory=list)
    cards: list[tuple[str, dict]] = field(default_factory=list)

    def audit(self):
        reply = "".join(self.chunks).strip()
        if not reply and not self.cards:
            return "请返回有效答复。"
        sources = {}
        if reply.startswith(("{", "```json")) or '"citations"' in reply:
            try:
                parsed = Answer.model_validate_json(reply.removeprefix("```json").removesuffix("```"))
            except ValidationError:
                return "答疑格式无效，请返回 answer 和 citations。"
            for anchor in parsed.citations:
                if anchor.id > len(self.passages):
                    return "引文编号越界，可能来自排除页，请仅使用本次 passages 中的编号。"
                source = self.passages[anchor.id - 1]
                if not anchor.quote.strip() or anchor.quote not in source["passage"]:
                    return "引文与对应原文不一致，请逐字摘录。"
                sources[anchor.id] = dict(source, citation_id=anchor.id)
            reply = parsed.answer
            self.chunks = [reply]
        else:
            # A plain-text provider cannot claim a passage it did not reproduce.
            sources = {i: p for i, p in enumerate(self.passages, 1) if p["passage"] in reply}
        if self.cards:
            reply += json.dumps(self.cards, ensure_ascii=False)
        # Older providers return prose. Check inline references even inside JSON answers.
        for number in re.findall(r"第\s*(\d+)\s*页|\bpage\s*(\d+)", reply, re.I):
            if not any(str(p["page"]) == "".join(number) for p in sources.values()):
                return "引用页码越界或已排除，请删除该引用。"
        for quote in re.findall(r"(?:原文|引文)[：:\s]*[“\"]([^”\"]+)[”\"]", reply):
            if not any(quote in p["passage"] for p in sources.values()):
                return "引文与对应原文不一致，请逐字摘录。"
        # Ignore code spans, fenced blocks and array subscripts in prose.
        prose = re.sub(r"(`+|~{3,}).*?\1", " ", reply, flags=re.S)
        for number in re.findall(r"(?<![A-Za-z0-9_])\[(\d+)\]", prose):
            if len(number) > len(str(len(self.passages))) or int(number) not in sources:
                return "引文编号越界，请仅使用本次 passages 中的编号。"
            index = int(number)
            sources[index] = dict(sources[index], citation_id=index)
        self.citations = list(sources.values())
        return ""


def step(state, name, start, **details):
    entry = {"node": name, "ms": round((perf_counter() - start) * 1000, 3), **details}
    return [*state["trace"], entry]


async def retrieve_and_budget(state: TutorState, runtime: Runtime[Generation]):
    start = perf_counter()
    run = runtime.context
    hits = await run.retrieve()
    run.passages = budget_passages(hits)
    run.citations = run.passages
    ids = [
        hashlib.sha256(json.dumps([p.get("document_id", p["document"]), p["page"], p["passage"]],
                                  default=str).encode()).hexdigest()[:24]
        for p in hits
    ]
    before = estimate([p["passage"] for p in hits]) if hits else 0
    used = estimate([p["passage"] for p in run.passages]) if hits else 0
    return {
        "retrieval": {"hit_ids": ids, "budget": MATERIAL_TOKENS, "tokens": used,
                      "trimmed_tokens": before - used, "dropped": len(hits) - len(run.passages)},
        "trace": step(state, "retrieve_and_budget", start),
    }


async def generate_candidate(state: TutorState, runtime: Runtime[Generation]):
    start = perf_counter()
    run = runtime.context
    run.chunks = await run.generate(run.passages, "")
    return {"trace": step(state, "generate_candidate", start)}


async def repair_candidate(state: TutorState, runtime: Runtime[Generation]):
    start = perf_counter()
    run = runtime.context
    run.chunks = await run.generate(run.passages, state["trace"][-1]["diagnostic"])
    return {"retry_count": state["retry_count"] + 1, "trace": step(state, "repair_candidate", start)}


async def verify_and_audit(state: TutorState, runtime: Runtime[Generation]):
    start = perf_counter()
    run = runtime.context
    error = await run.verify("".join(run.chunks)) if run.verify else run.audit()
    if error:
        status = "repair" if state["retry_count"] < 2 else "manual_review"
    else:
        status = "repaired" if state["retry_count"] else "first_pass"
    return {"status": status, "trace": step(state, "verify_and_audit", start, diagnostic=error)}


workflow = StateGraph(TutorState)
workflow.add_node(await_submission)
workflow.add_node(retrieve_and_budget)
workflow.add_node(generate_candidate)
workflow.add_node(verify_and_audit)
workflow.add_node(repair_candidate)
workflow.add_conditional_edges(
    START,
    lambda state: state["operation"],
    {"quiz": "await_submission", "answer": "retrieve_and_budget", "variant": "retrieve_and_budget"},
)
workflow.add_edge("await_submission", END)
workflow.add_edge("retrieve_and_budget", "generate_candidate")
workflow.add_edge("generate_candidate", "verify_and_audit")
workflow.add_edge("repair_candidate", "verify_and_audit")
workflow.add_conditional_edges(
    "verify_and_audit", lambda state: "repair_candidate" if state["status"] == "repair" else END,
    ["repair_candidate", END],
)


async def checkpointer(db):
    # Use the same transaction for the interrupt and its draft or submission.
    connection = (await db.get_raw_connection()).driver_connection
    return AsyncPostgresSaver(connection, serde=JsonPlusSerializer(allowed_msgpack_modules=None))


async def checkpoint_quiz(db, space_id, batch_token, *, confirm=False):
    config = {"configurable": {"thread_id": str(space_id)}}
    token = str(batch_token)
    with tracing_context(enabled=False):
        graph = workflow.compile(checkpointer=await checkpointer(db))
        saved = await graph.aget_state(config)
        if saved.values.get("batch_token") != token:
            if saved.interrupts:
                raise HTTPException(409, "测验已切换，请刷新")
            await graph.ainvoke(
                {"operation": "quiz", "batch_token": token, "submitted": False}, config
            )
        elif not saved.interrupts:
            raise HTTPException(409, "本轮已交卷，请刷新")
        if confirm:
            result = await graph.ainvoke(Command(resume=token), config)
            if not result.get("submitted"):
                raise HTTPException(409, "交卷未完成，请重试")


async def try_generation_lock(db, space_id):
    return await db.scalar(
        text("SELECT pg_try_advisory_xact_lock(hashtextextended(:thread, 0))"),
        {"thread": "tutor/" + str(space_id)},
    )


async def generation(db, space_id, run: Generation):
    config = {"configurable": {"thread_id": "tutor/" + str(space_id)}}
    with tracing_context(enabled=False):
        graph = workflow.compile(checkpointer=await checkpointer(db))
        result = await graph.ainvoke(
            {"operation": "variant" if run.verify else "answer", "retry_count": 0,
             "trace": [], "status": "pending", "retrieval": {}},
            config,
            context=run,
            durability="sync",
        )
    logging.getLogger(__name__).info("tutor_workflow %s", json.dumps(result, ensure_ascii=False))
    return result
