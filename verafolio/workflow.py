import json
import re
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from time import monotonic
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
    path: list[dict]
    retrieval: dict
    retries: int
    error: str
    first_pass: bool
    repaired_pass: bool
    status: str


async def await_submission(state: TutorState):
    confirmed = interrupt({"batch_token": state["batch_token"]})
    if confirmed != state["batch_token"]:
        raise HTTPException(409, "测验已切换，请刷新")
    return {"submitted": True}


def estimate(value):
    return (len(json.dumps(value, ensure_ascii=False).encode()) + 2) // 3


def budget_passages(hits, limit=4096, *, max_characters=None):
    selected = []
    texts = []
    clipped = 0
    for hit in hits:
        passage = hit["passage"][:max_characters]
        if estimate([*texts, passage]) > limit:
            low, high = 0, len(passage)
            while low < high:
                mid = (low + high + 1) // 2
                if estimate([*texts, passage[:mid]]) <= limit:
                    low = mid
                else:
                    high = mid - 1
            passage = passage[:low].rstrip()
            if not passage:
                break
        if max_characters:
            passage = passage.strip()
        if passage != hit["passage"]:
            hit = {**hit, "passage": passage, "page_text": passage}
            clipped += 1
        selected.append(hit)
        texts.append(passage)
    before = estimate([hit["passage"] for hit in hits]) if hits else 0
    used = estimate(texts) if texts else 0
    return selected, {
        "hit_ids": [f"S{i + 1}" for i in range(len(hits))],
        "kept_ids": [f"S{i + 1}" for i in range(len(selected))],
        "limit_tokens": limit, "used_tokens": used, "trimmed_tokens": before - used,
        "clipped": clipped, "dropped": len(hits) - len(selected),
    }


class Evidence(BaseModel, extra="forbid", str_strip_whitespace=True):
    id: str
    quote: str = Field(min_length=1)


class Answer(BaseModel, extra="forbid", str_strip_whitespace=True):
    answer: str = Field(min_length=1)
    citations: list[Evidence] = Field(min_length=1, max_length=24)


FEEDBACK = {
    "answer_schema": "答疑格式有误，请返回 answer 和非空 citations 数组。",
    "citation_scope": "引文超出本次可用范围。仅用已给段落编号，勿自行标注页码或来源。",
    "quote_mismatch": "引文与对应段落不一致。请逐字摘录支持结论的原文。",
    "unsupported": "答复缺少引文支持。请逐句对照原文，删除无依据的陈述和数字。",
    "variant_schema": "题目字段无效，请按给定 JSON 格式生成一道完整单选题。",
    "duplicate": "题干重复或选项不互异，请改变条件，提供四个不同选项。",
    "unsupported_stem": "无法从题干独立还原算式。请明确给出参数、约定与所求量。",
    "script_mismatch": "脚本缺失或与题干推导的算式不同。请保留原始操作数及运算顺序。",
    "sandbox_failed": "沙箱未确认所选答案。请检查算式能否执行，结果须与所选选项文字完全一致。",
}


PAGE_REFERENCE = re.compile(
    r"第\s*[0-9一二三四五六七八九十百千]+\s*页|\b(?:page|p\.)\s*\d+|\[S\d+\]|(?<![a-z0-9_\]])\[\d+\]", re.I
)
NUMBER = re.compile(r"([+\-−]?)\s*(\d+(?:\.\d+)?)")
NEGATION = re.compile(r"不|并非|没有|\b(?:no|not|never)\b", re.I)
SENTENCE = re.compile(r"[。！？!?\n]+|\.(?=\s|$)")


def terms(text):
    words = set(re.findall(r"[a-z]+", text.casefold()))
    return words.union(re.findall(r"(?=([\u4e00-\u9fff]{2}))", text))


def numbers(text):
    return {("-" if sign in ("-", "−") else "") + value for sign, value in NUMBER.findall(text)}


def supports(quote, sentence):
    if not numbers(sentence) <= numbers(quote):
        return False
    if sentence in quote:
        return True
    tokens = terms(sentence)
    return (
        bool(tokens) and len(tokens & terms(quote)) * 2 >= len(tokens)
        and bool(NEGATION.search(sentence)) == bool(NEGATION.search(quote))
    )


def supported(answer, citations):
    # Each claim must find one excerpt matching its wording, polarity and signed values.
    excerpts = [part.strip() for citation in citations for part in SENTENCE.split(citation.quote) if part.strip()]
    for part in SENTENCE.split(answer):
        sentence = part.strip()
        if sentence and not any(supports(quote, sentence) for quote in excerpts):
            return False
    return True


@dataclass
class Generation:
    # Only this ephemeral context holds the passages, candidate and bound Hub services.
    retrieve: Callable[[], Awaitable[tuple[list, dict]]]
    generate: Callable[[list, str], Awaitable[str]]
    verify_variant: Callable[[str], Awaitable[str]]
    passages: list = field(default_factory=list)
    candidate: str = ""
    answer: str = ""
    cited: list = field(default_factory=list)
    clarification: bool = False
    saver: AsyncPostgresSaver = field(init=False)

    def audit(self):
        self.cited = []
        self.answer = ""
        if self.clarification:
            return ""
        content = self.candidate.strip()
        if not self.passages or content in ("当前资料无法确认", "The sources do not establish this."):
            if PAGE_REFERENCE.search(content):
                return "citation_scope"
            self.answer = content
            return "" if content else "answer_schema"
        sources = {f"S{i + 1}": p for i, p in enumerate(self.passages)}
        try:
            reply = Answer.model_validate_json(content)
        except ValidationError:
            # Older adapters can return a verbatim extract without a JSON envelope.
            extract = content.removeprefix("根据原文，")
            for key, source in sources.items():
                if extract and extract in source["passage"]:
                    reply = Answer(answer=content, citations=[Evidence(id=key, quote=extract)])
                    break
            else:
                return "answer_schema"
        if PAGE_REFERENCE.search(reply.answer):
            return "citation_scope"
        cited = {}
        for citation in reply.citations:
            source = sources.get(citation.id)
            if not source:
                return "citation_scope"
            if citation.quote not in source["passage"]:
                return "quote_mismatch"
            cited[citation.id] = {**source, "citation_id": citation.id}
        if not supported(reply.answer.removeprefix("根据原文，"), reply.citations):
            return "unsupported"
        self.cited = list(cited.values())
        self.answer = reply.answer
        return ""


def step(state, name, start, **changes):
    node = {"node": name, "ms": round((monotonic() - start) * 1000, 3)}
    if changes.get("error"):
        node["error"] = changes["error"]
    return {"path": [*state["path"], node], **changes}


async def retrieve_and_budget(state: TutorState, runtime: Runtime[Generation]):
    start = monotonic()
    run = runtime.context
    run.passages, stats = await run.retrieve()
    return step(state, "retrieve_and_budget", start, retrieval=stats)


async def generate_candidate(state: TutorState, runtime: Runtime[Generation]):
    start = monotonic()
    run = runtime.context
    run.candidate = await run.generate(run.passages, "")
    return step(state, "generate_candidate", start)


async def repair_candidate(state: TutorState, runtime: Runtime[Generation]):
    start = monotonic()
    run = runtime.context
    run.candidate = await run.generate(run.passages, FEEDBACK[state["error"]])
    return step(state, "repair_candidate", start, retries=state["retries"] + 1)


async def verify_and_audit(state: TutorState, runtime: Runtime[Generation]):
    start = monotonic()
    run = runtime.context
    if state["operation"] == "variant":
        # The saver pipelines pending writes on the same transaction as the practice card.
        async with run.saver.lock:
            error = await run.verify_variant(run.candidate)
    else:
        error = run.audit()
    status = "passed"
    if error:
        status = "needs_review" if state["retries"] == 2 else "repair"
    return step(
        state, "verify_and_audit", start, error=error, status=status,
        first_pass=not error and not state["retries"],
        repaired_pass=not error and state["retries"] > 0,
    )


def after_audit(state: TutorState):
    if state["status"] == "repair":
        return "repair_candidate"
    return END


workflow = StateGraph(TutorState, context_schema=Generation)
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
workflow.add_conditional_edges("verify_and_audit", after_audit, ["repair_candidate", END])
workflow.add_edge("repair_candidate", "verify_and_audit")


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


async def generation(db, space_id, run: Generation, variant):
    config = {"configurable": {"thread_id": "tutor/" + str(space_id)}}
    with tracing_context(enabled=False):
        run.saver = await checkpointer(db)
        graph = workflow.compile(checkpointer=run.saver)
        return await graph.ainvoke(
            {"operation": "variant" if variant else "answer", "path": [], "retries": 0,
             "error": "", "status": "pending", "first_pass": False, "repaired_pass": False},
            config, context=run, durability="sync",
        )
