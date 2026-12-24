from time import time
from typing import Literal
from uuid import UUID, uuid4, uuid5

from fastapi import HTTPException
from pydantic import BaseModel, StrictBool
from sqlalchemy import select, update

from .quiz import Review, batches, review_schedules


class Retry(BaseModel, extra="forbid"):
    kind: Literal["review"]
    id: UUID
    choice: Literal["A", "B", "C", "D", "√", "×"]
    rating: Literal["again", "hard", "good", "easy"]


class Conquer(BaseModel, extra="forbid"):
    kind: Literal["conquered"]
    id: UUID
    value: StrictBool


DAY = 86_400_000


def schedule(due, history):
    last, days, ease = 0, 1, 2.5
    for event in history:
        at, rating = max(last, event["at"]), event["rating"]
        guarded = last > 0 and at < due and at - last < DAY * min(.25, days / 2)
        event["guarded"] = guarded
        if guarded and rating != "again":
            event["due"] = due
            continue
        if rating == "again":
            days, ease = 10 / 1440, max(1.3, ease - .2)
        elif rating == "hard":
            days, ease = max(1, days * 1.2), max(1.3, ease - .15)
        else:
            days = 3 if days <= 1 else days * ease
            if rating == "easy":
                days, ease = days * 1.3, min(3, ease + .15)
        days = min(365, days)
        next_due = at + int(DAY * days + .5)
        due, last = min(due, next_due) if guarded else next_due, at
        event["due"] = due
    return due


def reason(attempt, question):
    if attempt.choice != question["answer"]:
        return "wrong"
    if attempt.solution_viewed or attempt.hints_used:
        return "assisted"
    if attempt.confidence == "uncertain":
        return "uncertain"
    return None


async def study_plan(db, space_id, review: Review, history, coverage, edit: Retry | Conquer | None = None):
    query = select(batches.c.batch_token, review_schedules).join(review_schedules).where(batches.c.space_id == space_id)
    saved = {row.batch_token: row for row in await db.execute(query)}
    chapters = {chapter for unit in coverage.values() for chapter in unit}
    mistakes = {}
    for attempt in history:
        qid = attempt.question_id
        key = attempt.batch_token, qid
        if not attempt.choice or attempt.verification_status == "unverified" or key in review.disputed or qid in mistakes:
            continue
        question = review.question(review.snapshots[key])
        if not review.can_explain(question) or (not review.curated and question["chapter"] not in chapters):
            continue
        cause = reason(attempt, question)
        if not cause:
            continue
        row = saved[attempt.batch_token]
        item_id = uuid5(attempt.batch_token, qid)
        record = row.entries.setdefault(qid, {"history": [], "conquered": False})
        if edit and edit.id == item_id:
            if isinstance(edit, Conquer):
                record["conquered"] = edit.value
            else:
                if record["conquered"]:
                    raise HTTPException(409, "请先恢复复习。")
                if edit.choice not in ("√×" if len(question["options"]) == 2 else "ABCD"):
                    raise HTTPException(422, "请选择题目中的选项。")
                answer = question["answer"]
                record["history"].append({
                    "id": str(uuid4()), "at": int(time() * 1000), "answer": answer, "choice": edit.choice,
                    "rating": edit.rating if edit.choice == answer else "again",
                })
            await db.execute(update(review_schedules).where(review_schedules.c.batch_id == row.batch_id)
                             .values(entries=row.entries))
            edit = None
        events = [event.copy() for event in record["history"]]
        due = schedule(int(row.first_due.timestamp() * 1000), events)
        mistakes[qid] = {
            "id": item_id, "choice": attempt.choice, "reason": cause, "category": "",
            "question": {name: question[name] for name in (
                "id", "topic", "prompt", "answer", "options", "citation", "explanation",
            )},
            "conquered": record["conquered"], "history": events, "due": due,
        }
    if edit:
        raise HTTPException(409, "复习内容已变化，请刷新。")
    return {"tasks": [], "categories": [], "mistakes": sorted(mistakes.values(), key=lambda item: item["due"])}


def due_count(plan):
    now = int(time() * 1000)
    return sum(not item["conquered"] and item["due"] <= now for item in plan["mistakes"])
