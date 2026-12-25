import re
import unicodedata
from collections import Counter
from dataclasses import dataclass, field
from itertools import chain
from string import Formatter
from typing import Annotated, Literal
from uuid import NAMESPACE_URL, UUID, uuid4, uuid5

from fastapi import HTTPException
from fastapi.encoders import jsonable_encoder
from pydantic import BaseModel, Field, StrictBool, StringConstraints, TypeAdapter
from sqlalchemy import (
    Boolean,
    Column,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Integer,
    MetaData,
    Table,
    Text,
    UniqueConstraint,
    Uuid,
    delete,
    select,
    text,
    update,
)
from sqlalchemy.dialects.postgresql import JSONB, insert

from .curated import Citation, Curriculum, QueueDiagram
from .learning_ledger import Attempt, Replay, question_identity, replay, submit
from .vault import ConventionConflict
from .workflow import checkpoint_quiz, checkpointer

metadata = MetaData()
drafts = Table(
    "quiz_drafts",
    metadata,
    Column("space_id", Uuid, ForeignKey("spaces.id", ondelete="CASCADE"), primary_key=True),
    Column("batch_token", Uuid, nullable=False),
    Column("questions", JSONB, nullable=False),
    Column("sheet", Text, nullable=False, server_default=""),
    Column("revision", Integer, nullable=False, server_default="0"),
)
batches = Table(
    "submission_batches",
    metadata,
    Column("id", Integer, primary_key=True),
    Column("space_id", Uuid, ForeignKey("spaces.id", ondelete="CASCADE"), nullable=False),
    Column("batch_token", Uuid, nullable=False),
    Column("sheet", Text, nullable=False),
    Column("questions", JSONB, nullable=False),
    UniqueConstraint("space_id", "batch_token"),
)
review_schedules = Table(
    "review_schedules",
    metadata,
    Column("batch_id", Integer, ForeignKey("submission_batches.id", ondelete="CASCADE"), primary_key=True),
    Column("first_due", DateTime(timezone=True), nullable=False, server_default=text("CURRENT_DATE + 1")),
    Column("entries", JSONB, nullable=False, server_default="{}"),
)
attempts = Table(
    "attempts",
    metadata,
    Column(
        "batch_id",
        Integer,
        ForeignKey("submission_batches.id", ondelete="CASCADE"),
        primary_key=True,
    ),
    Column("position", Integer, primary_key=True),
    Column("fact", JSONB, nullable=False),
)
attempt = TypeAdapter(Attempt)
sessions = Table(
    "practice_sessions",
    metadata,
    Column("space_id", Uuid, ForeignKey("spaces.id", ondelete="CASCADE"), primary_key=True),
    Column("state", JSONB, nullable=False),
)
disputes = Table(
    "disputes",
    metadata,
    Column("id", Integer, primary_key=True),
    Column("space_id", Uuid, nullable=False),
    Column("batch_token", Uuid, nullable=False),
    Column("question_id", Text, nullable=False),
    Column("disputed", Boolean, nullable=False),
    Column("corrected_answer", Text),
    Column("convention", Text),
    ForeignKeyConstraint(
        ["space_id", "batch_token"],
        ["submission_batches.space_id", "submission_batches.batch_token"],
        ondelete="CASCADE",
    ),
)


class QuizItem(BaseModel, extra="forbid"):
    batch_token: UUID
    question_id: str = Field(min_length=1, max_length=128, pattern=r"^[^\x00]+$")


class Doubt(QuizItem):
    doubt: Annotated[
        str,
        StringConstraints(
            strip_whitespace=True, min_length=1, max_length=500, pattern=r"^[^\x00]+$"
        ),
    ]


class ConfirmAid(QuizItem):
    confirm_aid: StrictBool
    scratchpad: StrictBool = False


class Assistance(BaseModel):
    answer: str
    explanation: str


class Dispute(QuizItem):
    disputed: StrictBool
    corrected_answer: Literal["A", "B", "C", "D", "√", "×"] | None = None


class DraftSubmission(BaseModel, extra="forbid"):
    batch_token: UUID
    sheet: str = Field(max_length=2048, pattern=r"^[^\x00]*$")
    revision: int = Field(strict=True, ge=0)


class ConfirmBatch(DraftSubmission):
    confirm_submission: StrictBool
    confirm_blanks: StrictBool = False


class Grade(BaseModel):
    answer: str
    correct: bool | None
    disputed: bool = False
    corrections: list[str] = []


class Feedback(Grade):
    diagram_type: Literal["circular_queue", "reserved_slot"] | None = None
    explanation: str
    citation: Citation | None


class VariantOrigin(BaseModel):
    provenance: Literal["curated", "ai_generated", "imported"] = "curated"
    sample: bool = False


Content = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=2048, pattern=r"^[^\x00]+$"),
]


class ImportedQuestion(BaseModel, extra="forbid"):
    document_id: UUID
    page: int = Field(strict=True, ge=1)
    topic: Content
    prompt: Content
    options: list[Content]
    answer: Literal["A", "B", "C", "D", "√", "×"]
    confirm: StrictBool

    def validate_key(self):
        if not self.confirm:
            raise HTTPException(422, "请核对题目、答案和原文后确认导入。")
        judgement = self.options == ["√", "×"]
        if (not judgement and (len(self.options) != 4 or len(set(self.options)) != 4)) or (
            self.answer not in ("√×" if judgement else "ABCD")
        ):
            raise HTTPException(422, "请提供四个互异的选项或判断题，并核对标准答案。")


class VariantContent(BaseModel, extra="forbid"):
    prompt: Content
    options: tuple[Content, Content, Content, Content]
    answer: Literal["A", "B", "C", "D"]
    hints: tuple[Content, Content]
    explanation: Content
    script: str | None = None


class VariantQuestion(VariantContent):
    space_id: UUID
    parent_id: Content
    topic: Content
    sample: bool = False


def english_variant_stem(parent, passage, tail=False):
    if parent == "queue-length":
        target = (
            "The queue is nonempty and rear points to the last item."
            if tail else "Rear points to the next write position. Equal indices mean empty."
        )
        return (
            "A circular queue has {size} slots and reserves one slot. "
            "The read index is front = {front}, rear = {rear}. "
            f"{target} What is the queue length?"
        )
    if parent == "shared-stack":
        return "Two stacks share {size} slots and each uses {used} slots. How many slots remain?"
    if parent == "stack-order":
        return (
            "Push 1 through {size} onto an empty stack, pop {count} items, then push {values}. "
            "What is the value of pop number {index} in the next sequence of pops?"
        )
    if re.search(r"等差数列|\barithmetic (?:sequence|progression)\b", passage, re.I):
        return "The first term is {first} and the common difference is {difference}. What is the second term?"
    return ""


def _template_expression(question):
    normalized = unicodedata.normalize("NFKC", question["prompt"])
    prompt = re.sub(r"\s+", "", normalized)
    parent = question.get("parent_id", question.get("id"))
    tail = question.get("convention") == "tail"
    passage = question.get("citation", {}).get("passage", "")
    template = english_variant_stem(parent, passage, tail)
    if not template:
        return None
    # The prompt and parser share the same English grammar. Only operands vary.
    fields = {"first": r"-?\d+", "difference": r"-?\d+", "values": r"\d+(?:,\s*\d+)*"}
    pattern = ""
    for literal, field, _, _ in Formatter().parse(template):
        pattern += re.escape(literal)
        if field:
            pattern += "(" + fields.get(field, r"\d+") + ")"
    english = re.fullmatch(pattern, " ".join(normalized.split()), re.I)
    if parent == "queue-length":
        target = "队尾元素" if tail else "下一写入位"
        match = english or re.fullmatch(
            r"(?:循环队列|数组)长度?(?:为|=)?(\d+),front[=为](\d+),rear[=为](\d+),?"
            rf"指向{target}[。,.](?:队列长度|队长是多少|队内有几个元素)\?",
            prompt,
        )
        if match:
            size, front, rear = map(int, match.groups())
            if english and (size < 2 or (tail and (rear + 1) % size == front)):
                return None
            if max(front, rear) < size:
                if tail:
                    return f"({rear}-{front}+1+{size})%{size}"
                return f"({rear}-{front}+{size})%{size}"
    elif parent == "shared-stack":
        match = english or re.fullmatch(r"共享栈总容量(\d+),左栈和右栈各占(\d+)格,还剩几格\?", prompt)
        if match:
            size, used = map(int, match.groups())
            if size >= 2 * used:
                return f"{size}-2*{used}"
    elif parent == "stack-order":
        match = english or re.fullmatch(
            r"空栈从小到大压入1到(\d+),弹出(\d+)项,再依次压入(\d+(?:、\d+)*)。"
            r"接下来连续出栈,第(\d+)项是多少\?",
            prompt,
        )
        if match:
            size, popped, pushed, index = match.groups()
            if int(popped) < int(size) and int(index) == len(re.split("[、,]", pushed)) + 1:
                return f"{int(size)}-{int(popped)}"
    else:
        match = english or re.fullmatch(r"首项[为=](-?\d+),公差[为=](-?\d+),第二项是多少\?", prompt)
        if match:
            first, difference = map(int, match.groups())
            return f"{first}+{difference}"
    return None


def _stem(question):
    # Compare the unevaluated operands and operation, never the final answer alone.
    if expression := _template_expression(question):
        return "template:" + expression
    prompt = unicodedata.normalize("NFKC", question["prompt"]).casefold()
    return re.sub(r"[\s。.,?!、]+", "", prompt)


def verify_candidate(question, verify_variant):
    expression = _template_expression(question)
    script = question.get("script")
    if not expression or not script or "".join(script.split()) != f"print({expression})":
        return "unverified"
    return verify_variant(script, question["options"]["ABCD".index(question["answer"])])


def candidate_variants(candidates, space_id, review, session=None, *, parents):
    for card in session["cards"].values() if session else ():
        if (
            not card["attempt"]
            and card.get("question", {}).get("verification_status") == "unverified"
        ):
            yield card["question"]
    parents = {(q["id"], q["topic"]): q for q in parents}
    seen = {
        (q["topic"], q.get("citation", {}).get("document_id"), _stem(dict(q, prompt=q[part])))
        for q in chain(review.curriculum.variants if review.curated else (), review.bank, review.snapshots.values())
        for part in ("prompt", "submitted_prompt")
        if part in q
    }
    for candidate in candidates:
        parent = parents.get((candidate.parent_id, candidate.topic))
        if not parent or candidate.space_id != space_id:
            continue
        question = candidate.model_dump(mode="json", exclude={"space_id"})
        question["citation"] = parent["citation"]
        stem = _stem(question)
        identity = candidate.topic, parent["citation"].get("document_id"), stem
        if not stem or identity in seen or len(set(candidate.options)) != 4:
            continue
        yield dict(
            question,
            id="ai-" + uuid5(NAMESPACE_URL, f"{identity[1]}:{stem}" if identity[1] else stem).hex,
            variant=True,
            verification_status="unverified",
            provenance="ai_generated",
        )


class Retest(VariantOrigin):
    prompt: str
    options: list[str]
    attempt: Attempt
    feedback: Feedback | None

    @classmethod
    def from_attempt(cls, a, q, review):
        return cls(
            provenance=q.get("provenance", "curated"),
            sample=q.get("sample", False),
            prompt=q["submitted_prompt"],
            options=q["options"],
            attempt=a,
            feedback=review.feedback(a, q),
        )


class PreviousAttempt(BaseModel):
    attempt: Attempt
    prompt: str
    options: list[str]
    feedback: Grade | None


class BatchResult(BaseModel):
    attempts: list[Attempt]
    doubts: dict[str, list[str]]
    summary: Replay
    feedback: list[Feedback | None]
    diagram: QueueDiagram | None
    conflict: ConventionConflict | None = None
    previous: list[PreviousAttempt] = []
    missing_topics: list[str]
    deleted_source_topics: list[str]
    retests: list[Retest]


async def read_session(db, space_id, token):
    data = await db.scalar(select(sessions.c.state).where(sessions.c.space_id == space_id))
    if data and data["round_token"] == str(token):
        return data
    seen = data["seen"] if data else []
    if data:
        for bucket in ("cards", "sprint_cards"):
            seen.extend([topic, card["id"]] for topic, card in data.get(bucket, {}).items())
    return {"round_token": str(token), "cards": {}, "topic": None, "seen": seen}


def unseen_variants(questions, history, session, *, sprint=False):
    seen = {(a.topic, a.question_id) for a in history}
    seen.update(tuple(item) for item in session["seen"] if isinstance(item, list))
    other = session.get("cards" if sprint else "sprint_cards", {})
    seen.update((topic, card["id"]) for topic, card in other.items())
    for q in questions:
        if (q["topic"], q["id"]) not in seen and q["id"] not in session["seen"]:
            yield q


def available_variants(history, session, review, *, sprint=False):
    pool = {
        topic: card["question"]
        for topic, card in session.get("sprint_cards" if sprint else "cards", {}).items()
        if not card["attempt"]
        and card.get("question", {}).get("verification_status") == "rule_verified"
        and review.matches_parent(card["question"])
    }
    variants = review.curriculum.variants if review.curated else review.bank
    for q in unseen_variants(variants, history, session, sprint=sprint):
        if q["verification_status"] in ("curated", "rule_verified", "user_confirmed"):
            pool.setdefault(q["topic"], q)
    return pool


async def read_history(db, space_id: UUID) -> list[Attempt]:
    query = (
        select(attempts.c.fact)
        .join(batches)
        .where(batches.c.space_id == space_id)
        .order_by(batches.c.id, attempts.c.position)
    )
    return [attempt.validate_python(fact) for fact in (await db.scalars(query))]


def _convention(course, conflict: ConventionConflict | None, question_id: str, topic: str):
    if course and ((question_id, topic) in course.tail_answers or (question_id, topic) in course.tail_variants):
        return conflict.active if conflict else "next_slot"
    return None


def _version(question):
    return question["id"], question["topic"], question["prompt"], tuple(question["options"])


@dataclass
class Review:
    conflict: ConventionConflict | None
    bank: list[dict]
    curriculum: Curriculum | None
    current_round: UUID | None = None
    snapshots: dict[tuple[UUID, str], dict] = field(default_factory=dict)
    candidates: dict[str, dict] = field(default_factory=dict)
    disputed: set[tuple[UUID, str]] = field(default_factory=set)
    corrections: dict[tuple[str, str, str, tuple[str, ...]], list[str]] = field(
        default_factory=dict
    )

    @property
    def curated(self):
        return self.curriculum is not None

    @property
    def suspended(self):
        if not self.conflict:
            return set()
        if self.curated:
            return self.curriculum.rear_topics if self.conflict.active is None else set()
        return {
            q["topic"]
            for q in chain(self.bank, self.snapshots.values())
            if not self.conflict.permits(q.get("citation", {}).get("page_text", ""))
        }

    def matches_parent(self, question):
        if not question.get("parent_id"):
            return True
        identity = question["parent_id"], question["topic"]
        convention = question.get("convention", _convention(self.curriculum, None, *identity))
        return convention == _convention(self.curriculum, self.conflict, *identity)

    def question(self, original):
        q = original.copy()
        q.setdefault("submitted_prompt", original["prompt"])
        if not self.matches_parent(q):
            q["answer"] = None
            return q
        identity = q["id"], q["topic"]
        tail = self.curriculum and self.curriculum.tail_answers.get(identity)
        variant = self.curriculum and self.curriculum.tail_variants.get(identity)
        if (tail or variant) and self.conflict:
            if self.conflict.active == "tail":
                if variant:
                    q["prompt"], answer, q["hints"], q["explanation"] = variant
                else:
                    q["prompt"] = q["prompt"].replace("指向下一写入位", "指向队尾元素")
                    answer, q["explanation"] = tail
                q["answer"] = (
                    "ABCD"[q["options"].index(answer)] if q["options"].count(answer) == 1 else None
                )
                q["citation"] = self.conflict.tail.model_dump()
            elif self.conflict.active is None:
                q["prompt"] = q["prompt"].replace("指向下一写入位", "的约定待确认")
        if q["answer"] and (changes := self.corrections.get(_version(original))):
            q["corrections"] = [q["answer"], *changes]
            q["answer"] = changes[-1]
            q["explanation"] = "已按你更正的答案重新判分，请结合原文核对。"
        return q

    def answer_keys(self):
        return {key: self.question(q)["answer"] for key, q in self.snapshots.items()}

    def can_explain(self, q):
        return q["topic"] not in self.suspended and bool(q["answer"])

    def feedback(self, a: Attempt, q: dict) -> Feedback | None:
        if not self.can_explain(q):
            return None
        disputed = (a.batch_token, a.question_id) in self.disputed
        return Feedback(
            **q,
            disputed=disputed,
            correct=a.choice == q["answer"]
            if a.choice and not disputed and a.verification_status != "unverified"
            else None,
        )


async def read_review(db, space_id: UUID, conflict: ConventionConflict | None, bank, curriculum):
    query = select(disputes).where(disputes.c.space_id == space_id).order_by(disputes.c.id)
    review = Review(conflict, bank, curriculum)
    snapshots = (
        select(batches.c.batch_token, batches.c.questions, drafts.c.batch_token.label("active"))
        .outerjoin(drafts, drafts.c.space_id == batches.c.space_id)
        .where(batches.c.space_id == space_id)
    )
    for row in await db.execute(snapshots):
        if row.batch_token == row.active:
            review.current_round = row.batch_token
        for q in row.questions:
            review.snapshots[row.batch_token, q["id"]] = q
    for event in await db.execute(query):
        key = (event.batch_token, event.question_id)
        if event.disputed:
            review.disputed.add(key)
        else:
            review.disputed.discard(key)
        if event.corrected_answer and event.convention == _convention(
            curriculum, conflict, event.question_id, review.snapshots[key]["topic"]
        ):
            version = _version(review.snapshots[key])
            review.corrections.setdefault(version, []).append(event.corrected_answer)
    return review


async def record_dispute(db, state, action: Dispute):
    result = state.result
    if result and not state.sprint:
        current = zip(result.attempts, result.feedback, strict=True)
        previous = ((p.attempt, p.feedback) for p in result.previous)
        retests = ((r.attempt, r.feedback) for r in result.retests)
        visible = chain(current, previous, retests)
    elif state.personal_history and not state.sprint:
        visible = ((r.attempt, r.feedback) for r in state.personal_history)
    elif state.practice and state.practice.attempt:
        visible = [(state.practice.attempt, state.practice.feedback)]
    else:
        visible = []
    for a, feedback in visible:
        if (a.batch_token, a.question_id) != (action.batch_token, action.question_id):
            continue
        if not feedback or not a.choice or a.verification_status == "unverified":
            break
        if action.corrected_answer:
            if (feedback.answer in "√×") != (action.corrected_answer in "√×"):
                raise HTTPException(422, "更正答案须符合原题题型。")
            if action.disputed:
                raise HTTPException(422, "更正答案时请同时解除异议")
            if not feedback.disputed and feedback.answer != action.corrected_answer:
                raise HTTPException(409, "请先对当前判分提出异议")
        if action.disputed != feedback.disputed:
            await db.execute(
                insert(disputes).values(
                    space_id=state.id,
                    convention=_convention(state.review.curriculum, state.review.conflict, a.question_id, a.topic),
                    **action.model_dump(),
                )
            )
        return
    raise HTTPException(409, "请先选择本空间已判分的作答")


def _doubts(questions):
    return {q["id"]: q["doubts"] for q in questions if q.get("doubts")}


def batch_result(history: list[Attempt], row, review: Review, session) -> BatchResult | None:
    current = [a for a in history if a.batch_token == row.batch_token]
    if current:
        available = available_variants(history, session, review)
        missing = [a.topic for a in current if a.topic not in available]
        suspended = review.suspended
        conflict = review.conflict
        questions = {key: review.question(q) for key, q in review.snapshots.items()}
        for q in row.questions:
            questions[row.batch_token, q["id"]] = review.question(q)
        keys = {key: q["answer"] for key, q in questions.items()}
        older = {question_identity(a.question_id) for a in history if a.round_token != row.batch_token}
        variants = review.curriculum.variants if review.curated else ()
        supply = Counter(
            topic for topic, _ in {
                (q["topic"], question_identity(q["id"]))
                for q in chain(variants, review.bank, questions.values())
                if (review.curated and q in variants or q.get("variant"))
                and q["verification_status"] in ("curated", "rule_verified")
                and question_identity(q["id"]) not in older and review.matches_parent(q)
            }
        )
        diagram = None
        if review.curated and not suspended and any(q.get("diagram_type") == "circular_queue" for q in row.questions):
            diagram = review.curriculum.tail_diagram if conflict and conflict.active == "tail" else review.curriculum.diagram
        return BatchResult(
            attempts=current,
            doubts=_doubts(row.questions),
            summary=replay(
                history,
                row.batch_token,
                suspended=suspended,
                first_retests={k: UUID(v) for k, v in session.get("first_retests", {}).items()},
                paired_topics=[topic for topic, count in supply.items() if count >= 2],
                missing=set(missing),
                answer_keys=keys,
                disputed=review.disputed,
            ),
            feedback=[review.feedback(a, questions[a.batch_token, a.question_id]) for a in current],
            previous=[
                PreviousAttempt(
                    attempt=a,
                    prompt=q["submitted_prompt"],
                    options=q["options"],
                    feedback=review.feedback(a, q),
                )
                for a in history
                if a.batch_token != row.batch_token
                and not a.variant
                and a.choice
                and (q := questions.get((a.batch_token, a.question_id)))
                and q["options"]
            ],
            diagram=diagram,
            conflict=conflict,
            missing_topics=missing,
            deleted_source_topics=sorted(
                {q["topic"] for q in questions.values() if not q["options"]}
            ),
            retests=[
                Retest.from_attempt(a, q, review)
                for a in history
                if a.variant
                and (q := questions.get((a.batch_token, a.question_id)))
                and q["options"]
            ],
        )
    return None


async def submit_batch(
    db, space_id: UUID, batch: ConfirmBatch, conflict: ConventionConflict | None, curriculum
):
    if not batch.confirm_submission:
        raise HTTPException(422, "请先确认交卷")
    row = await locked_draft(db, space_id, batch)
    history = await read_history(db, space_id)
    review = await read_review(db, space_id, conflict, row.questions, curriculum)
    try:
        questions = [review.question(q) for q in row.questions]
        facts = submit(
            questions,
            batch.sheet,
            batch.batch_token,
            confirm_blanks=batch.confirm_blanks,
            history=history,
            suspended=review.suspended,
        )
    except ValueError as error:
        raise HTTPException(422, str(error)) from error
    if facts:
        await checkpoint_quiz(db, space_id, batch.batch_token, confirm=True)
        snapshots = [
            dict(original, submitted_prompt=q["prompt"])
            for original, q in zip(row.questions, questions, strict=True)
        ]
        await record_submission(db, space_id, batch.sheet, snapshots, facts)
    return batch_result(
        history + facts, row, review, await read_session(db, space_id, row.batch_token)
    )


async def record_submission(db, space_id, sheet, questions, facts):
    query = (
        insert(batches)
        .values(
            space_id=space_id, batch_token=facts[0].batch_token, sheet=sheet, questions=questions
        )
        .returning(batches.c.id)
    )
    batch_id = (await db.execute(query)).scalar_one()
    await db.execute(insert(review_schedules).values(batch_id=batch_id))
    await db.execute(
        insert(attempts),
        [
            {"batch_id": batch_id, "position": i, "fact": jsonable_encoder(a)}
            for i, a in enumerate(facts)
        ],
    )


async def locked_draft(db, space_id: UUID, draft: DraftSubmission):
    query = (
        select(drafts)
        .where(drafts.c.space_id == space_id, drafts.c.batch_token == draft.batch_token)
        .with_for_update()
    )
    row = (await db.execute(query)).mappings().first()
    if row is None:
        raise HTTPException(409, "测验已切换，请刷新")
    submitted = await db.scalar(
        select(batches.c.sheet).where(
            batches.c.space_id == space_id, batches.c.batch_token == draft.batch_token
        )
    )
    if submitted is not None:
        if not isinstance(draft, ConfirmBatch) or draft.sheet != submitted:
            raise HTTPException(409, "本次测验已经交卷")
    elif row.revision != draft.revision and row.sheet != draft.sheet:
        raise HTTPException(409, "已有更新的草稿，请刷新核对")
    return row


async def save_draft(db, space_id: UUID, draft: DraftSubmission) -> DraftSubmission:
    row = await locked_draft(db, space_id, draft)
    if row.sheet == draft.sheet:
        return draft.model_copy(update={"revision": row.revision})
    await db.execute(
        update(drafts)
        .where(drafts.c.space_id == space_id)
        .values(sheet=draft.sheet, revision=row.revision + 1)
    )
    return draft.model_copy(update={"revision": row.revision + 1})


async def quiz_help(db, state, action: Doubt | ConfirmAid):
    if not state.draft or action.batch_token != state.draft.batch_token:
        raise HTTPException(409, "请返回当前未交卷的测验")
    row = await locked_draft(db, state.id, state.draft)
    question = next((q for q in row.questions if q["id"] == action.question_id), None)
    if question is None:
        raise HTTPException(409, "本轮测验没有这道题")
    if isinstance(action, Doubt):
        doubts = question.setdefault("doubts", [])
        if action.doubt in doubts:
            return
        doubts.append(action.doubt)
    else:
        if not action.confirm_aid:
            raise HTTPException(422, "请先确认将本题转为有辅助练习")
        if not state.review.can_explain(state.review.question(question)):
            raise HTTPException(409, "教材约定或答案待确认，暂时无法提供解析")
        if action.scratchpad:
            question["hints_used"] = 1
        else:
            question["solution_viewed"] = True
    await db.execute(
        update(drafts).where(drafts.c.space_id == state.id).values(questions=row.questions)
    )


async def pending_quiz(db, space_id: UUID):
    submitted = select(batches.c.id).where(
        batches.c.space_id == space_id, batches.c.batch_token == drafts.c.batch_token
    )
    pending = select(drafts.c.batch_token, drafts.c.questions).where(
        drafts.c.space_id == space_id, ~submitted.exists()
    )
    return (await db.execute(pending)).first()


async def allow_index_changes(db, space_id: UUID):
    if await pending_quiz(db, space_id):
        raise HTTPException(409, "请先交卷，再调整检索或重建索引。")


async def delete_history(db, space_id: UUID):
    session = await db.scalar(select(sessions.c.state).where(sessions.c.space_id == space_id))
    if session:
        if session.get("sprint"):
            raise HTTPException(409, "请先退出冲刺，再删除学习记录")
        current = await db.scalar(select(drafts.c.batch_token).where(drafts.c.space_id == space_id))
        session["seen"] = []
        for bucket in ("cards", "sprint_cards"):
            cards = session.get(bucket, {})
            for key, card in list(cards.items()):
                if card["attempt"]:
                    del cards[key]
                elif session["round_token"] == str(current):
                    raise HTTPException(409, "请先完成本轮未交的练习，再删除学习记录")
        await db.execute(
            update(sessions).where(sessions.c.space_id == space_id).values(state=session)
        )
    if not await pending_quiz(db, space_id):
        await db.execute(delete(drafts).where(drafts.c.space_id == space_id))
        saver = await checkpointer(db)
        await saver.adelete_thread(str(space_id))
    await db.execute(delete(batches).where(batches.c.space_id == space_id))


async def current_quiz(db, space_id: UUID, review: Review):
    query = select(drafts).where(drafts.c.space_id == space_id)
    row = (await db.execute(query)).mappings().first()
    if (
        row
        and not review.curated
        and review.current_round
        and ([q["id"] for q in row.questions] != [q["id"] for q in review.bank])
    ):
        await restart_batch(db, space_id, review.bank)
        row = (await db.execute(query)).mappings().one()
        review.current_round = None
    if row is None:
        start = insert(drafts).values(space_id=space_id, batch_token=uuid4(), questions=review.bank)
        await db.execute(start.on_conflict_do_nothing())
        row = (await db.execute(query)).mappings().one()
    session = await read_session(db, space_id, row.batch_token)
    history = await read_history(db, space_id)
    result = batch_result(history, row, review, session)
    prior = Counter(question_identity(a.question_id) for a in history if a.choice and a.batch_token != row.batch_token)
    if result is None:
        await checkpoint_quiz(db, space_id, row.batch_token)
    questions = [review.question(q) for q in row.questions]
    return {
        "result": result,
        "doubts": _doubts(row.questions) if result is None else {},
        "assistance": {
            q["id"]: Assistance(**q)
            for q in questions
            if result is None and q.get("solution_viewed") and review.can_explain(q)
        },
        "draft": DraftSubmission(
            batch_token=row.batch_token, sheet=row.sheet, revision=row.revision
        )
        if result is None
        else None,
        "questions": [
            {"id": q["id"], "prompt": q["prompt"], "options": q["options"],
             **({"previous_attempts": count} if (count := prior[question_identity(q["id"])]) else {}),
             **({"hints_used": q["hints_used"]} if "hints_used" in q else {}),
             **({"verification_status": q["verification_status"]} if q.get("generated") or q["id"].endswith(":bank") else {})}
            for q in questions
        ],
    }


async def restart_batch(db, space_id: UUID, bank):
    await db.execute(
        update(drafts)
        .where(drafts.c.space_id == space_id)
        .values(batch_token=uuid4(), sheet="", questions=bank, revision=0)
    )
