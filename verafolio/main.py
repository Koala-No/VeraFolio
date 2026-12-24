import asyncio
from collections import Counter, defaultdict
from contextlib import asynccontextmanager
from datetime import datetime
from functools import partial
from secrets import compare_digest
from typing import Annotated, Literal, NotRequired, TypedDict
from uuid import UUID, uuid4

from fastapi import Depends, FastAPI, HTTPException, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from fastapi.sse import EventSourceResponse, ServerSentEvent
from pydantic import BaseModel, ConfigDict, Field, StrictBool
from sqlalchemy import (
    JSON,
    Boolean,
    Column,
    Integer,
    Table,
    Text,
    Uuid,
    inspect,
    select,
    text,
    update,
)
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import create_async_engine

from .curated import Citation, Curriculum, QueueDiagram
from .domain import Domain, Drill, read_domain
from .generated import GenerateQuiz, generate_quiz
from .learning_ledger import Replay, SprintItem, SprintOverlay
from .materials import Heading, register_materials
from .middleware import register_middleware
from .planning import Conquer, Retry, due_count, study_plan
from .practice import (
    OpenPractice,
    PracticeAction,
    PracticeCard,
    SprintRequest,
    current_practice,
    page_key,
    practice,
    practice_summary,
    preview_sprint,
    reading_overlay,
    save_session,
)
from .quiz import (
    Assistance,
    BatchResult,
    ConfirmAid,
    ConfirmBatch,
    Dispute,
    Doubt,
    DraftSubmission,
    ImportedQuestion,
    Retest,
    Review,
    VariantQuestion,
    batches,
    current_quiz,
    delete_history,
    drafts,
    metadata,
    pending_quiz,
    quiz_help,
    read_history,
    read_review,
    read_session,
    record_dispute,
    restart_batch,
    review_schedules,
    save_draft,
    sessions,
    submit_batch,
)
from .sandbox import DockerSandboxAdapter, VerificationSandbox
from .ink import register_ink
from .sources import refresh_sources
from .study import register_study
from .sync import compact_documents, register_sync
from .tutor import consent_active, register_tutor, requests
from .vault import (
    ConventionConflict,
    KnowledgeVault,
    LexicalHashEmbedder,
    OpenAICompatibleEmbedder,
    Rear,
    file_label,
)
from .workflow import checkpointer

LEGACY_COURSE = UUID("00000000-0000-4000-8000-000000000408")
spaces = Table(
    "spaces",
    metadata,
    Column("id", Uuid, primary_key=True),
    Column("subject", Text, nullable=False),
    Column("chapter", Text, nullable=False),
    Column("coverage", JSON, nullable=False),
    Column("study_mode", Text, nullable=False, server_default="learn_then_test"),
    Column("position", Integer, nullable=False, server_default="0"),
    Column("walkthrough_confirmed", Boolean, nullable=False, server_default="false"),
)


class ReadCard(BaseModel, extra="forbid"):
    position: int = Field(strict=True, ge=0)


StudyMode = Literal["learn_then_test", "direct_test", "practice_one_by_one"]


class ChooseMode(BaseModel, extra="forbid"):
    study_mode: StudyMode


class ConfirmWalkthrough(BaseModel, extra="forbid"):
    confirm_walkthrough: StrictBool


class RestartBatch(BaseModel, extra="forbid"):
    restart_batch: UUID
    latest: StrictBool = False


class DeleteHistory(BaseModel, extra="forbid"):
    confirm: StrictBool


class ChooseConvention(BaseModel, extra="forbid"):
    active_convention: Rear


Coverage = dict[Heading, list[Heading]]


def validate_coverage(coverage: Coverage, chapter: str):
    if not any(chapter in chapters for chapters in coverage.values()):
        raise HTTPException(422, "学习范围需包含当前章节")
    if any(len(set(chapters)) != len(chapters) for chapters in coverage.values()):
        raise HTTPException(422, "同一单元内不能有重复章节")


class Scope(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")
    subject: str = Field(pattern=r"^[^\x00-\x1f\x7f]+$", max_length=32)
    chapter: Heading


class SpaceSummary(Scope):
    id: UUID


class CreateSpace(Scope):
    domain: Domain = Field(default_factory=Domain)
    coverage: Coverage | None = None


class ConfigureScope(BaseModel, extra="forbid", str_strip_whitespace=True):
    coverage: Coverage


class Card(TypedDict):
    diagram_type: NotRequired[Literal["circular_queue"]]
    topic: str
    topics: NotRequired[list[str]]
    title: str
    body: str
    formula: str
    comparison: NotRequired[list[tuple[str, str, str]]]
    citation: NotRequired[Citation]


class Question(TypedDict):
    id: str
    previous_attempts: NotRequired[int]
    prompt: str
    options: list[str]
    verification_status: NotRequired[str]
    hints_used: NotRequired[int]


class PausedQuiz(TypedDict):
    batch_token: UUID
    pages: dict[str, tuple[UUID, int]]


class Workbench(SpaceSummary):
    domain: Domain
    tutor_available: bool
    outbound_consent: bool
    review: Review = Field(exclude=True)
    material_space: bool
    reading_only: bool
    study_mode: StudyMode
    position: int
    walkthrough_confirmed: bool
    coverage: dict[str, list[str]]
    available_chapters: list[str]
    quiz_topics: dict[str, list[str]]
    cards: list[Card]
    diagram: QueueDiagram | None = None
    questions: list[Question] = []
    quiz_pending: bool
    paused_quiz: PausedQuiz | None = None
    doubts: dict[str, list[str]] = {}
    assistance: dict[str, Assistance] = {}
    draft: DraftSubmission | None = None
    result: BatchResult | None = None
    practice: PracticeCard | None = None
    personal_history: list[Retest] = []
    personal_summary: Replay | None = None
    sprint: SprintOverlay | None = None
    sprint_started_at: datetime | None = None
    sprint_done: list[str] = []
    recommendations: list[SprintItem] = []
    pending_retests: list[str] = []
    candidate_topics: list[str] = []
    conflict: ConventionConflict | None = None

    @property
    def reading_materials(self):
        return self.material_space and (self.reading_only or bool(self.cards))


async def material_cards(db, space, vault):
    cards = []
    quiz_topics = {}
    chapters = [chapter for unit in space["coverage"].values() for chapter in unit]
    names = Counter()
    for chapter, citation, topics in await vault.readings(space["id"], chapters, db):
        quiz_topics.setdefault(chapter, {}).update(dict.fromkeys(topics or [chapter]))
        markdown = citation.document.lower().endswith(".md")
        formula = "" if markdown else next(
            (line for line in citation.passage.splitlines() if "=" in line), ""
        )
        label = citation.label
        if label == f"Page {citation.page}":
            label = f"第 {citation.page} 页"
        topic = f"{chapter} · {citation.document} {label}"
        names[topic] += 1
        if names[topic] > 1:
            topic += f"（第 {names[topic]} 份）"
        cards.append(
            {
                "title": chapter,
                "topic": topic,
                "topics": topics,
                "body": citation.page_text[:citation.page_text.index(citation.passage) + len(citation.passage)]
                if markdown else citation.passage,
                "formula": formula,
                "citation": citation.model_dump(),
            }
        )
    return chapters, cards, quiz_topics


async def load_workbench(db, space, vault: KnowledgeVault, candidates, llm, curriculum) -> Workbench:
    if space is None:
        raise HTTPException(404, "学习空间不存在")
    curated = curriculum if curriculum and space["id"] == curriculum.space_id else None
    single = space["study_mode"] == "practice_one_by_one"
    quiz = single or space["study_mode"] == "direct_test" or space["walkthrough_confirmed"]
    conflict = await vault.convention_conflict(space["id"], connection=db)
    cards = curated.cards if curated and not quiz else []
    bank = curated.questions if curated else []
    available_chapters = [space["chapter"]]
    quiz_topics: dict[str, dict[str, None]] = {}
    if cards and conflict and conflict.active == "tail":
        cards = [curated.cards[0]] + [
            {**card, **tail, "citation": conflict.tail.model_dump()}
            for card, tail in zip(curated.cards[1:], curated.tail_cards, strict=True)
        ]
    retired_draft = False
    if not curated:
        chapters, cards, quiz_topics = await material_cards(db, space, vault)
        available_chapters = list(quiz_topics)
        selected = await db.scalar(select(drafts.c.questions).where(drafts.c.space_id == space["id"]))
        if space["id"] == LEGACY_COURSE and selected and "document_id" not in selected[0]["citation"]:
            retired_draft = True
            quiz = False
            space = {**space, "study_mode": "learn_then_test", "walkthrough_confirmed": False}
        if selected and selected[0].get("generated") and all(q["chapter"] in chapters for q in selected):
            bank = selected
        else:
            bank = await vault.question_bank(db, space["id"], cards)
    review = await read_review(db, space["id"], conflict, bank, curated)
    if not curated and not (quiz and bank):
        space = {**space, **await reading_overlay(db, space["id"], cards, review)}
    elif quiz:
        cards = []
    assessment = {}
    if bank and quiz and (not single or review.current_round):
        assessment = await current_quiz(db, space["id"], review)
    pending = None if retired_draft else await pending_quiz(db, space["id"])
    if pending and cards:
        cards = [
            {
                "topic": card["topic"] if curated else f"第 {i} 张资料卡",
                "title": card["title"] if curated else "资料目录",
                "body": "本章统测尚未交卷。请返回测验标记疑问，交卷后再看讲解。",
                "formula": "",
            }
            for i, card in enumerate(cards, 1)
        ]
    diagram = None
    if curated and cards and cards[space["position"]].get("diagram_type") == "circular_queue":
        diagram = curated.tail_diagram if conflict and conflict.active == "tail" else curated.diagram
    state = Workbench(
        **space,
        domain=await read_domain(db, space["id"]),
        tutor_available=llm is not None,
        outbound_consent=await consent_active(db, space["id"]),
        material_space=not curated,
        reading_only=not bank,
        available_chapters=available_chapters,
        quiz_topics={} if pending else {name: list(tags) for name, tags in quiz_topics.items()},
        review=review,
        quiz_pending=bool(pending),
        cards=cards,
        diagram=diagram,
        conflict=None if bank and quiz else conflict,
        **(
            await current_practice(
                db, space["id"], assessment.get("result"), single, review, candidates
            )
            if curated or (bank and quiz and not pending)
            else {}
        ),
        **assessment,
    )
    if pending and state.conflict:
        state.conflict.limit_to_definitions()
    if not curated and not pending and not state.result:
        history = await read_history(db, state.id)
        state.personal_summary = practice_summary(history, review.current_round or state.id, review)
        state.personal_history = [
            Retest.from_attempt(a, review.question(q), review)
            for a in history
            if (q := review.snapshots.get((a.batch_token, a.question_id))) and q["options"]
        ]
    if not curated and pending:
        state.practice = None
        state.candidate_topics = []
        if not state.draft:
            state.paused_quiz = {
                "batch_token": pending.batch_token,
                "pages": {
                    q["id"]: (UUID(q["citation"]["document_id"]), q["citation"]["page"])
                    for q in pending.questions
                },
            }
    if (
        state.practice
        and pending
        and any(
            q["topic"] == state.practice.topic and not q.get("solution_viewed")
            for q in pending.questions
        )
    ):
        state.practice.hints = [
            "先列出已知条件和要求的量。",
            "按题意逐步记录中间状态，再核对选项。",
        ][: len(state.practice.hints)]
    if pending and state.practice and state.practice.feedback:
        state.practice.feedback.citation = None
        state.practice.feedback.explanation = "本章统测尚未交卷，交卷后再看这道变式的解析。"
    return state


def create_app(
    database_url: str,
    *,
    embedder: OpenAICompatibleEmbedder | None = None,
    qdrant=None,
    candidates: tuple[dict, ...] | list[dict] = (),
    curriculum: Curriculum | None = None,
    public_transport=None,
    sandbox: VerificationSandbox | None = None,
    verification_timeout_ms: int = 5000,
    llm=None,
    access_token: str = "",
    web_origin: str = "",
) -> FastAPI:
    engine = create_async_engine(
        make_url(database_url).set(drivername="postgresql+psycopg"), hide_parameters=True
    )
    vault = KnowledgeVault(
        engine, embedder or LexicalHashEmbedder(), llm.client if llm else None, qdrant, public_transport
    )
    sandbox = sandbox or DockerSandboxAdapter()
    verify_variant = partial(sandbox.verify_variant, timeout_ms=verification_timeout_ms)
    workbench = partial(
        load_workbench, vault=vault, curriculum=curriculum, candidates=[VariantQuestion(**q) for q in candidates], llm=llm
    )

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        try:
            async with engine.connect() as connection:
                db = await connection.execution_options(isolation_level="AUTOCOMMIT")
                saver = await checkpointer(db)
                await saver.setup()
            async with engine.begin() as db:
                await db.execute(text("CREATE EXTENSION IF NOT EXISTS vector"))
                initialized = await db.run_sync(lambda conn: inspect(conn).has_table("spaces"))
                migrate_reviews = initialized and not await db.run_sync(
                    lambda conn: inspect(conn).has_table("review_schedules")
                )
                await db.run_sync(spaces.metadata.create_all)
                if migrate_reviews:
                    # Earlier batches have no submission time. Schedule their first review for tomorrow.
                    await db.execute(insert(review_schedules).from_select(["batch_id"], select(batches.c.id))
                                     .on_conflict_do_nothing())
                await compact_documents(db)
                await vault.initialize(db)
                if initialized:
                    await db.execute(
                        text("ALTER TABLE spaces ADD COLUMN IF NOT EXISTS coverage json")
                    )
                    await db.execute(
                        text(
                            "UPDATE spaces SET coverage = json_build_object(subject, json_build_array(chapter)) "
                            "WHERE coverage IS NULL"
                        )
                    )
            async with asyncio.TaskGroup() as jobs:
                source_job = jobs.create_task(refresh_sources(vault))
                try:
                    yield
                finally:
                    source_job.cancel()
        finally:
            await vault.reranker.close()
            await engine.dispose()

    async def require_access(auth: Annotated[HTTPAuthorizationCredentials, Depends(HTTPBearer())]):
        if not compare_digest(auth.credentials.encode(), access_token.encode()):
            raise HTTPException(401, "访问令牌无效", headers={"WWW-Authenticate": "Bearer"})

    app = FastAPI(
        title="VeraFolio · 知隅",
        lifespan=lifespan,
        dependencies=[Depends(require_access)] if access_token else [],
    )
    origins = [
        "http://tauri.localhost",
        "https://tauri.localhost",
        "tauri://localhost",
        "http://127.0.0.1:5173",
        "http://localhost:5173",
    ]
    if web_origin.startswith(("https://", "http://")):
        origins.append(web_origin.rstrip("/"))
    app.add_middleware(
        CORSMiddleware,
        allow_origins=origins,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
        allow_headers=["Authorization", "Content-Type"],
    )
    app.state.vault = vault

    @app.get("/api/health")
    async def health(response: Response):
        response.headers["Cache-Control"] = "no-store"
        async with engine.connect() as db:
            await db.execute(select(1))
        return {"status": "ok"}

    catalog = select(spaces.c.id, spaces.c.subject, spaces.c.chapter)
    if curriculum:
        catalog = catalog.order_by((spaces.c.id == curriculum.space_id).desc())
    else:
        catalog = catalog.where((spaces.c.id != LEGACY_COURSE) | text("""(
            spaces.position > 0 OR spaces.study_mode <> 'learn_then_test'
            OR EXISTS (SELECT FROM source_documents WHERE space_id=spaces.id)
            OR EXISTS (SELECT FROM study_records WHERE space_id=spaces.id)
            OR EXISTS (SELECT FROM quiz_drafts WHERE space_id=spaces.id)
            OR EXISTS (SELECT FROM submission_batches WHERE space_id=spaces.id)
            OR EXISTS (SELECT FROM practice_sessions WHERE space_id=spaces.id)
            OR EXISTS (SELECT FROM tutor_requests WHERE space_id=spaces.id)
        )"""))
    catalog = catalog.order_by(spaces.c.subject, spaces.c.chapter, spaces.c.id)

    @app.get("/api/spaces")
    async def list_spaces() -> list[SpaceSummary]:
        async with engine.connect() as db:
            return (await db.execute(catalog)).mappings().all()

    @app.get("/api/spaces/overview")
    async def overview(response: Response):
        response.headers["Cache-Control"] = "no-store"
        # Reading the catalog must not create quiz drafts or load textbook bodies.
        query = catalog.add_columns(
            spaces.c.position, spaces.c.coverage, sessions.c.space_id.label("session"),
            (drafts.c.batch_token.is_not(None) & batches.c.id.is_(None)).label("closed"),
            batches.c.batch_token.label("current_round"),
            select(batches.c.id).where(batches.c.space_id == spaces.c.id).correlate(spaces).exists().label("attempted"),
        ).select_from(spaces).outerjoin(drafts).outerjoin(sessions).outerjoin(
            batches, (batches.c.space_id == spaces.c.id) & (batches.c.batch_token == drafts.c.batch_token)
        )
        async with engine.connect() as db:
            rows = (await db.execute(query)).all()
            documents = defaultdict(list)
            for source in await db.execute(text("""
                SELECT d.space_id, d.id, d.name, d.chapter, d.pdf_data IS NOT NULL OR d.recording IS NOT NULL AS uploaded,
                    ARRAY(SELECT page_no FROM source_pages p
                        WHERE p.space_id=d.space_id AND p.document_id=d.id AND p.parse_status='ok'
                            AND NOT (p.page_no=ANY(d.excluded_pages)) ORDER BY p.page_no) AS pages
                FROM source_documents d WHERE d.space_id=ANY(:ids) ORDER BY d.name, d.id
            """), {"ids": [r.id for r in rows if not r.closed]}):
                documents[source.space_id].append(source)
            items = []
            for row in rows:
                item = {"id": row.id, "pending": row.closed, "kind": "practice", "due": 0, "sources": []}
                items.append(item)
                if row.closed:
                    continue
                topic = None
                if row.session:
                    session = await read_session(db, row.id, row.current_round or row.id)
                    topic = session["topic"]
                    active = session["cards"].get(topic)
                    item["pending"] = bool(session.get("sprint") or active and not active.get("paused"))
                chapters = defaultdict(list)
                for source in documents[row.id]:
                    pages = source.pages
                    name = file_label(source.name) if source.uploaded else source.name
                    entry = {"id": source.id, "name": name, "count": len(pages)}
                    if pages and not item["pending"]:
                        entry["page"] = pages[0]
                    item["sources"].append(entry)
                    chapters[source.chapter].extend(f"{source.id}:{page}" for page in pages)
                if item["pending"]:
                    continue
                course = curriculum if curriculum and curriculum.space_id == row.id else None
                if course:
                    total, position = len(course.cards), row.position
                else:
                    keys = [key for unit in row.coverage.values() for chapter in unit for key in chapters[chapter]]
                    total, position = len(keys), keys.index(topic) if topic in keys else 0
                item["kind"] = "reading" if total else "space"
                if total:
                    item.update(position=position + 1, total=total)
                if row.attempted:
                    conflict = await vault.convention_conflict(row.id, connection=db)
                    review = await read_review(db, row.id, conflict, [], course)
                    history = await read_history(db, row.id)
                    item["due"] = due_count(await study_plan(db, row.id, review, history, row.coverage))
                    summary = practice_summary(history, row.current_round or row.id, review)
                    verified = [s for s in summary.mastery.values() if s not in {"unverified", "conflict_suspended"}]
                    if verified:
                        item.update(kind="mastery", progress=round(100 * verified.count("provisionally_mastered") / len(verified)))
            return items

    @app.post("/api/spaces", status_code=201)
    async def create_space(scope: CreateSpace) -> Workbench:
        if scope.coverage is None:
            scope.coverage = {scope.subject: [scope.chapter]}
        validate_coverage(scope.coverage, scope.chapter)
        async with engine.begin() as db:
            query = insert(spaces).values(id=uuid4(), **scope.model_dump(exclude={"domain"})).returning(spaces)
            space = (await db.execute(query)).mappings().one()
            if scope.domain.pack or scope.domain.skills:
                await scope.domain.save(db, space["id"])
            return await workbench(db, space)

    @app.put("/api/spaces/{space_id}/domain")
    async def mount(space_id: UUID, domain: Domain) -> Workbench:
        async with engine.begin() as db:
            current = select(spaces).where(spaces.c.id == space_id).with_for_update()
            space = (await db.execute(current)).mappings().first()
            if not space:
                raise HTTPException(404, "学习空间不存在")
            await domain.save(db, space_id)
            await db.execute(text("DELETE FROM tutor_requests WHERE space_id=:space"), {"space": space_id})
            return await workbench(db, space)

    @app.get("/api/spaces/{space_id}/drills/{key}")
    async def read_drill(space_id: UUID, key: str) -> Drill | None:
        async with engine.connect() as db:
            return await db.scalar(text("""
                SELECT body FROM study_records WHERE space_id=:space AND kind='drill' AND id=:key
            """), {"space": space_id, "key": key})

    @app.put("/api/spaces/{space_id}/drills", status_code=204)
    async def save_drill(space_id: UUID, drill: Drill):
        async with engine.begin() as db:
            if not await db.scalar(select(spaces.c.id).where(spaces.c.id == space_id).with_for_update()):
                raise HTTPException(404, "学习空间不存在")
            previous = await db.scalar(text("""
                SELECT body FROM study_records WHERE space_id=:space AND kind='drill' AND id=:key
            """), {"space": space_id, "key": drill.id})
            last = Drill.model_validate(previous) if previous else None
            if last == drill:
                return
            if drill.attempt != (last.attempt if last else 0) + 1:
                raise HTTPException(409, "练习记录已更新，请重新打开本题。")
            await db.execute(text("""
                INSERT INTO study_records (space_id,kind,id,body)
                VALUES (:space,'drill',:id,CAST(:body AS jsonb))
                ON CONFLICT (space_id,kind,id) DO UPDATE SET body=excluded.body
            """), {"space": space_id, "id": drill.id, "body": drill.model_dump_json()})

    @app.get("/api/spaces/{space_id}")
    async def read_space(space_id: UUID) -> Workbench:
        async with engine.begin() as db:
            current = select(spaces).where(spaces.c.id == space_id).with_for_update(read=True)
            space = (await db.execute(current)).mappings().first()
            return await workbench(db, space)

    async def planning(space_id, response, edit=None):
        response.headers["Cache-Control"] = "no-store"
        async with engine.begin() as db:
            query = select(spaces.c.coverage).where(spaces.c.id == space_id).with_for_update(read=edit is None)
            coverage = await db.scalar(query)
            if coverage is None:
                raise HTTPException(404, "学习空间不存在。")
            if await pending_quiz(db, space_id):
                raise HTTPException(409, "请先交卷，再查看复习记录。")
            course = curriculum if curriculum and curriculum.space_id == space_id else None
            conflict = await vault.convention_conflict(space_id, connection=db)
            review = await read_review(db, space_id, conflict, [], course)
            session = await read_session(db, space_id, review.current_round or space_id)
            card = session["cards"].get(session["topic"])
            if session.get("sprint") or card and not card.get("paused"):
                raise HTTPException(409, "请先结束本次练习。")
            return await study_plan(db, space_id, review, await read_history(db, space_id), coverage, edit)

    @app.get("/api/spaces/{space_id}/planning")
    async def read_plan(space_id: UUID, response: Response):
        return await planning(space_id, response)

    @app.put("/api/spaces/{space_id}/planning")
    async def update_plan(space_id: UUID, response: Response, edit: Retry | Conquer):
        return await planning(space_id, response, edit)

    @app.delete("/api/spaces/{space_id}/history", status_code=204)
    async def clear_history(space_id: UUID, action: DeleteHistory):
        if not action.confirm:
            raise HTTPException(422, "请确认删除当前空间的学习记录")
        async with engine.begin() as db:
            current = select(spaces.c.id).where(spaces.c.id == space_id).with_for_update()
            if not await db.scalar(current):
                raise HTTPException(404, "学习空间不存在")
            await delete_history(db, space_id)
            await db.execute(text("DELETE FROM study_records WHERE space_id=:space AND kind='drill'"), {"space": space_id})

    @app.post("/api/spaces/{space_id}/questions", status_code=201)
    async def import_question(space_id: UUID, item: ImportedQuestion):
        item.validate_key()
        async with engine.begin() as db:
            current = select(spaces).where(spaces.c.id == space_id).with_for_update()
            state = await workbench(db, (await db.execute(current)).mappings().first())
            if (
                state.quiz_pending
                or state.sprint
                or not any(
                    item.topic in card.get("topics", [])
                    and card["citation"]["document_id"] == item.document_id
                    and card["citation"]["page"] == item.page
                    for card in state.cards
                )
            ):
                raise HTTPException(409, "请选择当前范围内的资料页和考点。")
            if any(q["prompt"] == item.prompt for q in state.review.bank):
                raise HTTPException(409, "本轮范围已包含这道题。")
            await vault.import_question(db, space_id, item)

    async def current_step(space_id: UUID, position: int):
        state = await read_space(space_id)
        if state.quiz_pending or not state.cards or position != state.position:
            raise HTTPException(404, "当前没有这一步讲解")
        if not state.review.curriculum:
            return state.cards[position]["citation"]["page_text"]
        steps = curriculum.tail_steps if state.conflict and state.conflict.active == "tail" else curriculum.steps
        return steps[position]

    @app.get("/api/spaces/{space_id}/steps/{position}", response_class=EventSourceResponse)
    async def explain_step(step: str = Depends(current_step)):
        yield ServerSentEvent(event="step", data=step)

    @app.put("/api/spaces/{space_id}/draft")
    async def edit_draft(space_id: UUID, draft: DraftSubmission) -> DraftSubmission:
        async with engine.begin() as db:
            if not await db.scalar(select(spaces.c.id).where(spaces.c.id == space_id)):
                raise HTTPException(404, "学习空间不存在")
            return await save_draft(db, space_id, draft)

    @app.post("/api/spaces/{space_id}/submissions")
    async def confirm_batch(space_id: UUID, batch: ConfirmBatch) -> BatchResult:
        async with engine.begin() as db:
            active = await db.scalar(
                select((spaces.c.study_mode == "direct_test") | spaces.c.walkthrough_confirmed)
                .where(spaces.c.id == space_id)
                .with_for_update()
            )
            if active is None:
                raise HTTPException(404, "学习空间不存在")
            if not active or (await read_session(db, space_id, space_id)).get("sprint"):
                raise HTTPException(409, "当前没有进行中的测验")
            conflict = await vault.convention_conflict(space_id, connection=db)
            return await submit_batch(db, space_id, batch, conflict, curriculum if curriculum and curriculum.space_id == space_id else None)

    @app.post("/api/spaces/{space_id}/sprint")
    async def sprint(space_id: UUID, request: SprintRequest) -> SprintOverlay:
        async with engine.begin() as db:
            current = select(spaces).where(spaces.c.id == space_id).with_for_update(read=True)
            space = (await db.execute(current)).mappings().first()
            state = await workbench(db, space)
            return await preview_sprint(db, state, request)

    @app.patch("/api/spaces/{space_id}")
    async def study(
        space_id: UUID,
        action: ReadCard
        | GenerateQuiz
        | ConfigureScope
        | ChooseMode
        | ConfirmWalkthrough
        | RestartBatch
        | ChooseConvention
        | PracticeAction
        | Doubt
        | ConfirmAid
        | Dispute,
    ) -> Workbench:
        async with engine.begin() as db:
            current = select(spaces).where(spaces.c.id == space_id).with_for_update()
            space = (await db.execute(current)).mappings().first()
            state = await workbench(db, space)
            if state.material_space and state.quiz_pending and (
                isinstance(action, ChooseMode) and action.study_mode != "direct_test"
                or isinstance(action, ConfirmWalkthrough | PracticeAction | ReadCard | GenerateQuiz)
            ):
                raise HTTPException(409, "测验进行中，请先交卷再查看原文。")
            if isinstance(
                action,
                GenerateQuiz
                | ChooseMode
                | ConfigureScope
                | ConfirmWalkthrough
                | RestartBatch
                | ChooseConvention
                | ReadCard,
            ):
                await db.execute(
                    update(requests).where(requests.c.space_id == space_id).values(token=uuid4())
                )
            if isinstance(action, PracticeAction):
                await practice(db, state, action, verify_variant)
                return await workbench(db, space)
            if state.material_space and isinstance(action, ReadCard):
                if action.position >= len(state.cards):
                    raise HTTPException(422, "当前范围没有这张资料卡")
                data = await read_session(db, space_id, state.review.current_round or space_id)
                data["topic"] = page_key(state.cards[action.position])
                await save_session(db, space_id, data)
                return await workbench(db, space)
            if isinstance(action, Dispute):
                await record_dispute(db, state, action)
                return await workbench(db, space)
            if state.sprint:
                raise HTTPException(409, "请先退出冲刺，原进度会保留")
            if isinstance(action, Doubt | ConfirmAid):
                await quiz_help(db, state, action)
                return await workbench(db, space)
            if isinstance(action, ChooseConvention):
                if state.draft:
                    raise HTTPException(409, "请先交卷或回到讲解核对约定")
                await vault.choose_convention(space_id, action.active_convention, connection=db)
                return await workbench(db, space)
            if isinstance(action, RestartBatch):
                if not state.result or state.result.attempts[0].batch_token != action.restart_batch:
                    raise HTTPException(409, "只能重做已交卷的本次测验")
                bank = state.review.bank
                if action.latest and state.material_space:
                    _, cards, _ = await material_cards(db, space, vault)
                    bank = await vault.question_bank(db, space_id, cards)
                    if not bank:
                        raise HTTPException(409, "当前范围内没有可用题目，请先导入或核对题库")
                await restart_batch(db, space_id, bank)
                return await workbench(db, space)
            if isinstance(action, GenerateQuiz):
                await generate_quiz(db, vault, state, action.generate_quiz, verify_variant)
                changes = {"study_mode": "direct_test", "walkthrough_confirmed": False}
            elif isinstance(action, ConfigureScope):
                validate_coverage(action.coverage, state.chapter)
                chapters = {chapter for unit in action.coverage.values() for chapter in unit}
                if (
                    state.material_space
                    and state.quiz_pending
                    and any(q["chapter"] not in chapters for q in state.review.bank)
                ):
                    raise HTTPException(409, "请先交卷，再移除本轮测验涉及的章节。")
                changes = {"coverage": action.coverage}
            elif isinstance(action, ReadCard):
                if action.position >= len(state.cards):
                    raise HTTPException(422, "本章没有这张讲解卡")
                changes = {"position": action.position}
            elif isinstance(action, ChooseMode):
                changes = {"study_mode": action.study_mode, "walkthrough_confirmed": False}
            else:
                if not action.confirm_walkthrough or state.position != len(state.cards) - 1:
                    raise HTTPException(409, "请在最后一张讲解卡确认学完本章")
                changes = {"walkthrough_confirmed": True}
            query = update(spaces).where(spaces.c.id == space_id).values(**changes)
            updated = (await db.execute(query.returning(spaces))).mappings().one()
            state = await workbench(db, updated)
            if (
                not state.reading_only
                and state.study_mode == "practice_one_by_one"
                and not state.practice
            ):
                token = state.result.attempts[0].batch_token if state.result else space_id
                topic = next(
                    (
                        item.topic
                        for item in state.recommendations
                        if not state.result or item.topic in state.result.summary.queue
                    ),
                    None,
                )
                if topic:
                    await practice(
                        db, state, OpenPractice(practice=topic, round_token=token), verify_variant
                    )
                    return await workbench(db, updated)
            return state

    register_ink(app, vault, read_space, llm)
    register_sync(app, engine)
    register_materials(app, vault, read_space, llm)
    register_middleware(app, vault, spaces, llm, verify_variant, sandbox)
    register_tutor(app, vault, spaces, workbench, llm, verify_variant)
    register_study(app, vault, spaces, workbench, llm)
    return app
