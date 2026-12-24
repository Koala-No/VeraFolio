import re
from collections import Counter
from collections.abc import Mapping, Sequence
from collections.abc import Set as AbstractSet
from dataclasses import dataclass, replace
from typing import Literal
from uuid import UUID

type ConfidenceFlag = Literal["confident", "uncertain", "unknown", "self_skipped", "unanswered"]


@dataclass(frozen=True)
class Answer:
    choice: str | None
    confidence: ConfidenceFlag


@dataclass(frozen=True)
class Attempt(Answer):
    batch_token: UUID
    question_id: str
    topic: str
    correct: bool | None
    verification_status: Literal["curated", "user_confirmed", "rule_verified", "unverified"]
    variant: bool = False
    hints_used: int = 0
    solution_viewed: bool = False
    round_token: UUID | None = None


def question_identity(identifier: str) -> str:
    return identifier.partition(":")[0] if identifier.startswith("exercise-") else identifier


def parse_sheet(sheet: str, choices: Sequence[str]) -> list[Answer]:
    flags: dict[str, ConfidenceFlag] = {
        "": "unanswered",
        "稍后": "unanswered",
        "?": "unknown",
        "跳": "self_skipped",
    }
    tokens = re.split(r"\r\n|[,，\r\n]", sheet)
    preview = []
    for i, token in enumerate(tokens):
        if i >= len(choices):
            raise ValueError(f"第 {i + 1} 项超出题数")
        token = token.strip().upper().translate(str.maketrans("ＡＢＣＤ？", "ABCD?"))
        if token in flags:
            preview.append(Answer(None, flags[token]))
        else:
            choice = token.removesuffix("?")
            if len(choice) != 1 or choice not in choices[i]:
                raise ValueError(f"第 {i + 1} 项无法识别")
            preview.append(Answer(choice, "uncertain" if token != choice else "confident"))
    return preview + [Answer(None, "unanswered")] * (len(choices) - len(tokens))


def submit(
    questions: Sequence[dict],
    sheet: str,
    batch_token: UUID,
    *,
    confirm_blanks: bool = False,
    hints_used: int = 0,
    solution_viewed: bool = False,
    round_token: UUID | None = None,
    history: Sequence[Attempt] = (),
    suspended: AbstractSet[str] = frozenset(),
) -> list[Attempt]:
    if any(a.batch_token == batch_token for a in history):
        return []
    choices = ["√×" if q["options"] == ["√", "×"] else "ABCD" for q in questions]
    answers = parse_sheet(sheet, choices)
    if not (confirm_blanks or solution_viewed) and any(
        a.confidence == "unanswered" for a in answers
    ):
        raise ValueError("请补全答案或确认留空")
    return [
        Attempt(
            a.choice,
            a.confidence,
            batch_token,
            question["id"],
            question["topic"],
            a.choice == question["answer"]
            if a.choice
            and question["answer"] is not None
            and question["verification_status"] != "unverified"
            and question["topic"] not in suspended
            else None,
            question["verification_status"],
            question.get("variant", False),
            hints_used=question["hints_used"] if "hints_used" in question else hints_used,
            solution_viewed=solution_viewed
            or question.get("solution_viewed", False)
            or question["verification_status"] == "user_confirmed",
            round_token=round_token,
        )
        for question, a in zip(questions, answers, strict=True)
    ]


@dataclass(frozen=True)
class IndependentRetestPassRate:
    total: int
    paired: int = 0
    passed: int = 0
    not_started: int = 0
    assisted: int = 0
    missing: int = 0
    failed: int = 0
    abandoned: int = 0


@dataclass(frozen=True)
class Replay:
    counts: dict[str, int]
    mastery: dict[str, str]
    queue: list[str]
    retest: IndependentRetestPassRate
    evidence: dict[str, list[Attempt]]
    skipped: set[str]
    mistakes: dict[str, UUID]


def replay(
    history: Sequence[Attempt],
    batch_token: UUID,
    *,
    missing: AbstractSet[str] = frozenset(),
    first_retests: Mapping[str, UUID] | None = None,
    paired_topics: Sequence[str] = (),
    suspended: AbstractSet[str] = frozenset(),
    answer_keys: Mapping[tuple[UUID, str], str | None] | None = None,
    disputed: AbstractSet[tuple[UUID, str]] = frozenset(),
) -> Replay:
    counts = Counter()
    mastery = {}
    seen = set()
    evidence = {}
    weak = {}
    round_topics = {}
    skipped = set()
    mistakes = {}
    for a in history:
        mastery.setdefault(a.topic, "unverified")
        identity = (a.topic, question_identity(a.question_id))
        unseen = identity not in seen
        seen.add(identity)
        if a.topic in suspended:
            mastery[a.topic] = "conflict_suspended"
            continue
        key = (a.batch_token, a.question_id)
        if key in disputed:
            if mastery[a.topic] == "unverified":
                mastery[a.topic] = "conflict_suspended"
            continue
        if a.verification_status == "unverified":
            if a.batch_token == batch_token:
                counts["unverified"] += 1
            continue
        if answer_keys and key in answer_keys:
            answer = answer_keys[key]
            if answer is None:
                if mastery[a.topic] == "unverified":
                    mastery[a.topic] = "conflict_suspended"
                continue
            if a.choice:
                a = replace(a, correct=a.choice == answer)
        if a.choice and a.correct is None:
            mastery[a.topic] = "conflict_suspended"
            continue
        if a.choice and (not a.correct or a.hints_used or a.solution_viewed or a.confidence == "uncertain"):
            mistakes[a.question_id] = a.batch_token
        if a.batch_token == batch_token:
            outcome = a.confidence if a.correct is None else "right" if a.correct else "wrong"
            counts[outcome] += 1
        if a.batch_token == batch_token or a.round_token == batch_token:
            round_topics[a.topic] = None
        viewed = a.variant and a.solution_viewed and a.confidence == "unanswered"
        deferred = a.confidence in ("unanswered", "self_skipped") and not viewed
        unaided = a.confidence == "confident" and not (a.hints_used or a.solution_viewed)
        independent = unseen and unaided
        if (
            a.variant
            and unseen
            and a.round_token in (None, batch_token)
            and (not first_retests or first_retests.get(a.topic, a.batch_token) == a.batch_token)
            and weak.get(a.topic) in ("missing", "not_started")
        ):
            if deferred:
                weak[a.topic] = "abandoned"
            elif not (a.correct or viewed):
                weak[a.topic] = "failed"
            else:
                weak[a.topic] = "passed" if independent else "assisted"
        if deferred:
            if (
                a.batch_token == batch_token
                or a.round_token == batch_token
                or (a.variant and a.round_token is None and a.topic in weak)
            ):
                skipped.add(a.topic)
            continue
        if a.correct and not unseen and unaided and a.topic in evidence:
            continue
        previous = evidence.pop(a.topic, [])
        if not (a.correct or viewed):
            mastery[a.topic] = "needs_remediation"
        elif not independent:
            mastery[a.topic] = "needs_verification"
        else:
            evidence[a.topic] = [*previous[-1:], a]
            mastery[a.topic] = (
                "provisionally_mastered"
                if previous and (a.variant or previous[-1].variant)
                else "verified_once"
            )
        if a.batch_token == batch_token and (not a.correct or not independent):
            weak[a.topic] = "missing" if a.topic in missing else "not_started"

    queue = [
        topic
        for state in ("needs_remediation", "needs_verification")
        for topic in round_topics
        if mastery[topic] == state and topic not in skipped
    ]
    rate = IndependentRetestPassRate(len(weak), len(weak.keys() & set(paired_topics)), **Counter(weak.values()))
    return Replay(dict(counts), mastery, queue, rate, evidence, skipped, mistakes)


def proactive_brief(
    *,
    enabled: bool,
    mastery: Mapping[str, str],
    attempts: Sequence[dict],
    due: Sequence[dict],
    drift: Sequence[dict],
    related: Sequence[tuple[str, str]],
    practice: dict | None,
) -> dict | None:
    if not enabled:
        return None
    if practice is not None:
        topic = practice["topic"]
        recent = [a for a in attempts if a["topic"] == topic][-2:]
        if len(recent) == 2 and all(a["correct"] is False for a in recent):
            ids = [a["id"] for a in recent]
            return {"kind": "repeat", "reasons": [{"reason": "repeat", "topic": topic, "ids": ids}]}
        if practice["seconds"] >= 180:
            stall = {"reason": "stall", "topic": topic, "ids": [practice["session"]]}
            return {"kind": "stall", "reasons": [stall]}
        return None
    for pair in related:
        if pair[0] != pair[1] and all(mastery.get(t) == "provisionally_mastered" for t in pair):
            reasons = []
            for topic in pair:
                ids = [a["id"] for a in attempts if a["topic"] == topic and a["correct"]][-2:]
                reasons.append({"reason": "mastered", "topic": topic, "ids": ids})
            return {"kind": "synthesis", "reasons": reasons}
    latest = {a["topic"]: a["id"] for a in attempts}
    reasons = []
    # Match JavaScript's UTF-16 ordering, including non-BMP topic names.
    for topic in sorted(mastery, key=lambda t: t.encode("utf-16-be")):
        reason = mastery[topic]
        if reason in ("needs_remediation", "needs_verification"):
            ids = [latest[topic]] if topic in latest else []
            reasons.append({"reason": reason, "topic": topic, "ids": ids})
    for reason, sources in (("due", due), ("drift", drift)):
        for source in sources:
            reasons.append({"reason": reason, "topic": source["topic"], "ids": [source["id"]]})
    return {"kind": "opening", "reasons": reasons} if reasons else None


@dataclass(frozen=True)
class SprintItem:
    topic: str
    minutes: int
    reason: str


@dataclass(frozen=True)
class SprintOverlay:
    covered: list[SprintItem]
    deferred: list[SprintItem]
    review_minutes: int
    minutes: int | None
    brief: bool
    page_keys: list[str] | None = None


def plan_sprint(
    estimates: dict[str, int],
    summary: Replay,
    *,
    minutes: int | None,
    focus: str | None = None,
    brief: bool = False,
    important: AbstractSet[str] = frozenset(),
    missing: AbstractSet[str] = frozenset(),
) -> SprintOverlay:
    reasons = {
        "needs_remediation": "答错或不会，先核对关键一步",
        "needs_verification": "待独立验证，换一道新题",
        "unverified": "尚未验证",
        "verified_once": "已独立通过一次",
        "provisionally_mastered": "暂时掌握，巩固迁移",
        "conflict_suspended": "暂停计分，需确认约定或异议",
    }
    covered, deferred = [], []
    left = minutes

    def priority(topic):
        state = summary.mastery.get(topic, "unverified")
        return (
            topic in summary.skipped,
            topic != focus,
            topic not in important,
            list(reasons).index(state),
        )

    for topic in sorted(estimates, key=priority):
        cost = estimates[topic]
        reason = reasons[summary.mastery.get(topic, "unverified")]
        if summary.mastery.get(topic) == "conflict_suspended":
            deferred.append(SprintItem(topic, cost, reason))
        elif topic in summary.skipped:
            deferred.append(SprintItem(topic, cost, "本轮跳过"))
        elif topic in missing:
            deferred.append(SprintItem(topic, cost, "待补题"))
        elif brief and covered:
            deferred.append(SprintItem(topic, cost, "单卡暂缓"))
        elif left is not None and cost + (2 if covered else 0) > left:
            deferred.append(SprintItem(topic, cost, "时间不足"))
        else:
            label = "手动指定 · " if topic == focus else "重要 · " if topic in important else ""
            covered.append(SprintItem(topic, cost, label + reason))
            if left is not None:
                left -= cost
    return SprintOverlay(
        covered, deferred, 2 if covered and left is not None and left >= 2 else 0, minutes, brief
    )
