import asyncio
import base64
import hashlib
import json
import logging
import re
import unicodedata
from contextlib import nullcontext
from dataclasses import dataclass
from functools import cache
from typing import TYPE_CHECKING, Literal, Protocol
from uuid import UUID, uuid4

import jieba
from httpx import AsyncClient, HTTPError
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine

from .ingestion import ANSWER_HEADING, FRONT_MATTER, MARKDOWN_HEADING, Unit, extract_figures, page_image, parse, pdf_crop, question_page
from .vectors import (
    InvalidMaterial,
    PgVectorAdapter,
    QdrantHttpAdapter,
    VectorStorePort,
)
from .rerank_worker import Reranker
from .workflow import checkpointer

if TYPE_CHECKING:
    from .media import Track


def evaluate_retrieval(
    golden: dict[str, set[str]], results: dict[str, list[str]], k: int
) -> dict[str, float]:
    if k < 1 or not golden or not all(golden.values()):
        raise ValueError("Provide a positive cutoff and at least one relevant passage per query")
    recall = reciprocal = 0.0
    for query, relevant in golden.items():
        ranked = results[query]
        recall += len(relevant.intersection(ranked[:k])) / len(relevant)
        reciprocal += next((1 / i for i, hit in enumerate(ranked, 1) if hit in relevant), 0)
    return {f"Recall@{k}": recall / len(golden), "MRR": reciprocal / len(golden)}


class MissingMaterial(LookupError):
    pass


@cache
def _tokenizer():
    # The default debug output includes the user's cache directory.
    jieba.setLogLevel(logging.WARNING)
    tokenizer = jieba.Tokenizer()
    for word in (
        "循环队列",
        "队头",
        "队尾",
        "判满",
        "判空",
        "入队",
        "出队",
        "后进先出",
        "先进先出",
    ):
        tokenizer.add_word(word)
    return tokenizer


def search_terms(body: str) -> list[str]:
    normalized = (
        unicodedata.normalize("NFKC", body)
        .lower()
        .translate(
            str.maketrans(
                {
                    "−": " minus ",
                    "-": " minus ",
                    "+": " plus ",
                    "%": " mod ",
                }
            )
        )
    )
    return [word for word in _tokenizer().cut_for_search(normalized, HMM=False) if word.isalnum()]


@dataclass(frozen=True)
class OutboundConsent:
    space_id: UUID
    provider: str
    model: str
    passages: tuple[str, ...]


class ConsentRequired(PermissionError):
    def __init__(self, preview: OutboundConsent):
        super().__init__("请先核对外发服务和片段")
        self.preview = preview


class EmbedderPort(Protocol):
    provider: str
    endpoint: str
    model: str
    dimension: int

    async def embed(self, space_id: UUID, passages: list[str], consent: OutboundConsent | None): ...


class _Embedding(BaseModel):
    model_config = ConfigDict(strict=True, allow_inf_nan=False)
    index: int
    embedding: list[float] = Field(min_length=1, max_length=16000)


class OpenAICompatibleEmbedder:
    provider = "openai"

    @property
    def endpoint(self):
        return str(
            self.client.base_url.copy_with(username=None, password=None, query=None, fragment=None)
        )

    def __init__(self, client: AsyncClient, model: str, dimension: int = 1024):
        self.dimension = dimension
        self.client = client
        self.model = model

    async def embed(self, space_id: UUID, passages: list[str], consent: OutboundConsent | None):
        preview = OutboundConsent(space_id, self.endpoint, self.model, tuple(passages))
        if consent != preview:
            raise ConsentRequired(preview)
        try:
            response = await self.client.post(
                "embeddings",
                follow_redirects=False,
                json={
                    "model": self.model,
                    "input": passages,
                    "dimensions": self.dimension,
                },
            )
            response.raise_for_status()
            rows = [_Embedding.model_validate(row) for row in response.json()["data"]]
            rows.sort(key=lambda row: row.index)
            if [row.index for row in rows] != list(range(len(passages))):
                raise ValueError
            if any(len(row.embedding) != self.dimension for row in rows):
                raise ValueError
            return [row.embedding for row in rows]
        except (HTTPError, TypeError, ValueError, KeyError):
            raise InvalidMaterial("向量服务暂不可用或返回数据无效，请重试") from None


class LexicalHashEmbedder:
    provider = "local"
    model = "jieba-blake2s-v1"
    dimension = 1024
    endpoint = "local"

    async def embed(self, space_id: UUID, passages: list[str], consent: OutboundConsent | None):
        vectors = []
        for passage in passages:
            vector = [0.0] * self.dimension
            for token in search_terms(passage):
                digest = hashlib.blake2s(token.encode(), digest_size=2).digest()
                vector[int.from_bytes(digest) % self.dimension] += 1
            vectors.append(vector)
        return vectors


def file_label(name: str) -> str:
    if name.lower().startswith("file:"):
        return re.split(r"[\\/]|%2f|%5c", re.split(r"[?#]", name, 1)[0], flags=re.I)[-1].strip()
    if re.match(r"(?:[a-z]:|~)?[\\/]", name, re.I):
        return name.replace("\\", "/").rsplit("/", 1)[-1].strip()
    return name


def _source_metadata(row, field):
    # Older uploads have no provenance flag. Only retained files identify a name as file metadata.
    return {**row, field: file_label(row[field])} if row.uploaded else row


class Citation(BaseModel):
    document_id: UUID
    document: str
    page: int
    label: str
    figure_hashes: list[str]
    page_text: str
    passage: str
    page_image: str | None = Field(default=None, exclude_if=lambda value: value is None)


Rear = Literal["tail", "next_slot"]


class ConventionConflict(BaseModel):
    tail: Citation
    next_slot: Citation
    active: Rear | None = None

    def permits(self, passage: str):
        if "rear" not in passage.lower():
            return True
        definitions = {
            "next_slot" if match["next"] else "tail" for match in _REAR.finditer(passage)
        }
        return definitions == {self.active}

    def limit_to_definitions(self):
        for source in (self.tail, self.next_slot):
            definition = _REAR.search(source.passage)
            source.page_text = source.passage = definition[0].strip() if definition else ""


_REAR = re.compile(
    r"(?<![a-z])rear\s*(?:指针\s*)?(?:指向|表示|指的是|为|[:：→])\s*"
    r"(?:(?P<next>(?:队?尾(?:\s*元素)?的?\s*)?"
    r"(?:(?:下一(?:个|次)?|下次)(?:可?写入|插入)?的?(?:空位|位置|位|空格)|后一(?:个位置|位)))"
    r"|(?:队?尾(?:\s*元素)?|最后一个元素))"
    r"[ \t]*(?:[。.；;]|(?=[，,、）)\n\r]|$))",
    re.IGNORECASE,
)


_SEARCH = text("""
    WITH eligible AS NOT MATERIALIZED (
        SELECT c.*
        FROM source_chunks c JOIN source_documents d
            ON d.space_id = c.space_id AND d.id = c.document_id
        WHERE c.space_id = :space AND NOT (c.page_no = ANY(d.excluded_pages))
            AND (CAST(:chapters AS text[]) IS NULL OR d.chapter = ANY(:chapters))
    ), outline AS MATERIALIZED (
        SELECT e.document_id, e.page_no, e.start_pos, e.end_pos, 1 AS rank
        FROM eligible e JOIN source_pages p USING (space_id,document_id,page_no)
        WHERE e.start_pos = 0 AND p.headings @@ to_tsquery('simple', :terms)
        ORDER BY ts_rank(p.headings, to_tsquery('simple', :terms)) DESC, document_id, page_no LIMIT 24
    ), lexical AS (
        SELECT document_id, page_no, start_pos, end_pos,
            dense_rank() OVER (ORDER BY ts_rank(words, to_tsquery('simple', :terms)) DESC) AS rank
        FROM eligible WHERE words @@ to_tsquery('simple', :terms)
    ), dense AS (
        SELECT document_id, page_no, start_pos, end_pos,
            dense_rank() OVER (ORDER BY score DESC) AS rank
        FROM eligible JOIN unnest(CAST(:points AS uuid[]), CAST(:scores AS float8[]))
            AS hits(point_id, score) USING (point_id)
    ), fused AS (
        SELECT document_id, page_no, start_pos, end_pos, sum(1.0 / (60 + rank)) AS score
        FROM (SELECT * FROM outline UNION ALL SELECT * FROM lexical UNION ALL SELECT * FROM dense) candidates
        WHERE rank <= 50
        GROUP BY document_id, page_no, start_pos, end_pos
    ), best AS (
        SELECT DISTINCT ON (document_id, page_no) * FROM fused
        ORDER BY document_id, page_no, score DESC, start_pos
    )
    SELECT b.score, b.document_id, d.name AS document, b.page_no AS page, p.page_text, p.label, p.figure_hashes,
        d.pdf_data IS NOT NULL OR d.recording IS NOT NULL AS uploaded,
        substr(p.page_text, b.start_pos + 1, b.end_pos - b.start_pos) AS passage
    FROM best b JOIN source_pages p USING (document_id, page_no)
        JOIN source_documents d ON d.space_id = p.space_id AND d.id = b.document_id
    WHERE p.space_id = :space
    ORDER BY b.score DESC, b.document_id, b.page_no LIMIT 16
""")


def _headings(name, pages):
    markdown = name.lower().endswith(".md")
    first = True
    for number, body in enumerate(pages, 1):
        if markdown:
            body = FRONT_MATTER.sub('', body, count=1)
        lines = [line for line in body.splitlines() if line.strip()]
        for line in lines[:2 if first else 1]:
            if markdown:
                line = MARKDOWN_HEADING.sub("", line)
            yield number, re.sub(r"[\x00-\x1f\x7f]", " ", line).strip()[:80].strip()
            first = False


def _passages(pages):
    for number, body in pages:
        for line in re.finditer(r"[^\r\n]+", body):
            start = line.start()
            while start < line.end():
                end = min(start + 800, line.end())
                passage = body[start:end]
                if passage.strip():
                    yield number, start, end, passage
                if end == line.end():
                    break
                # Keep a formula spanning a long line's cut in a single citation.
                start = end - 80


class SourceDocument(BaseModel):
    media: dict | None = Field(default=None, exclude_if=lambda value: value is None)
    id: UUID
    name: str
    chapter: str
    topics: list[str]
    page_count: int
    unit_labels: list[str]
    figure_hashes: list[list[str]]
    indexed_chunks: int
    figure_count: int
    scan_pages: list[int]
    excluded_pages: list[int]


class KnowledgeVault:
    def __init__(
        self,
        engine: AsyncEngine,
        embedder: EmbedderPort,
        model_client: AsyncClient | None,
        qdrant: AsyncClient | None,
        public_transport=None,
    ):
        self.public_transport = public_transport
        self.reranker = Reranker()
        self.engine = engine
        self.embedder = embedder
        self.model_client = model_client
        self.qdrant = qdrant
        self.qdrant_url = str(qdrant.base_url) if qdrant else None

    async def convention_conflict(
        self, space_id: UUID, *, connection: AsyncConnection | None = None
    ) -> ConventionConflict | None:
        async with self.engine.connect() if connection is None else nullcontext(connection) as db:
            rows = await db.execute(
                text("""
                SELECT p.document_id, d.name AS document, p.page_no AS page, p.page_text, p.label, p.figure_hashes,
                    d.pdf_data IS NOT NULL OR d.recording IS NOT NULL AS uploaded
                FROM source_pages p JOIN source_documents d
                    ON p.space_id = d.space_id AND p.document_id = d.id
                LEFT JOIN (
                    SELECT * FROM convention_conflicts WHERE space_id = :space
                    ORDER BY id DESC LIMIT 1
                ) chosen ON (p.document_id, p.page_no) IN (
                    (chosen.tail_id, chosen.tail_page), (chosen.next_id, chosen.next_page)
                )
                WHERE p.space_id = :space AND NOT (p.page_no = ANY(d.excluded_pages))
                    AND p.page_text ILIKE '%rear%'
                ORDER BY chosen.id NULLS LAST, d.name, p.document_id, p.page_no FOR SHARE OF d
                """),
                {"space": space_id},
            )
            citations = {}
            for row in rows.mappings():
                body = row.page_text
                for match in _REAR.finditer(body):
                    key = "next_slot" if match["next"] else "tail"
                    if key in citations:
                        continue
                    start = 1 + max(body.rfind(c, 0, match.start()) for c in "。.；;！？\r\n")
                    citations[key] = Citation(**_source_metadata(row, "document"), passage=body[start : match.end()].strip())
                    if len(citations) == 2:
                        conflict = ConventionConflict(**citations)
                        conflict.active = await db.scalar(
                            text("""
                            SELECT active FROM convention_conflicts
                            WHERE space_id = :space AND tail_id = :tail AND tail_page = :a
                                AND next_id = :next AND next_page = :b
                            ORDER BY id DESC LIMIT 1
                            """),
                            self._pair(space_id, conflict),
                        )
                        return conflict
            return None

    @staticmethod
    def _pair(space_id, conflict):
        return {
            "space": space_id,
            "tail": conflict.tail.document_id,
            "a": conflict.tail.page,
            "next": conflict.next_slot.document_id,
            "b": conflict.next_slot.page,
        }

    async def choose_convention(
        self, space_id: UUID, active: Rear, *, connection: AsyncConnection | None = None
    ):
        async with self.engine.begin() if connection is None else nullcontext(connection) as db:
            await db.execute(
                text("SELECT id FROM spaces WHERE id = :space FOR UPDATE"), {"space": space_id}
            )
            conflict = await self.convention_conflict(space_id, connection=db)
            if conflict is None or active not in ("tail", "next_slot"):
                raise InvalidMaterial("请先核对当前空间的两处约定原文")
            if active != conflict.active:
                await db.execute(
                    text("""
                    INSERT INTO convention_conflicts
                        (space_id, tail_id, tail_page, next_id, next_page, active)
                    VALUES (:space, :tail, :a, :next, :b, :active)
                    """),
                    {**self._pair(space_id, conflict), "active": active},
                )

    async def initialize(self, db: AsyncConnection):
        await db.execute(text("""
            CREATE TABLE IF NOT EXISTS linked_sources (
                space_id uuid REFERENCES spaces ON DELETE CASCADE,
                id uuid PRIMARY KEY, url text NOT NULL, manifest jsonb NOT NULL DEFAULT '{}',
                pending_index_rebuild boolean NOT NULL DEFAULT false,
                due timestamptz NOT NULL DEFAULT now(), failed boolean NOT NULL DEFAULT false,
                UNIQUE (space_id, url)
            )
        """))
        await db.execute(
            text("""
            CREATE TABLE IF NOT EXISTS source_documents (
                space_id uuid REFERENCES spaces ON DELETE CASCADE,
                id uuid, name text NOT NULL, chapter text NOT NULL, topics text[] NOT NULL,
                page_count int NOT NULL, excluded_pages int[] NOT NULL DEFAULT '{}',
                PRIMARY KEY (space_id, id)
            )
        """)
        )
        await db.execute(
            text("""
            CREATE TABLE IF NOT EXISTS study_records (
                space_id uuid REFERENCES spaces ON DELETE CASCADE,
                document_id uuid, kind text, id text, body jsonb NOT NULL,
                PRIMARY KEY (space_id, kind, id),
                FOREIGN KEY (space_id, document_id) REFERENCES source_documents ON DELETE CASCADE
            )
        """)
        )
        await db.execute(
            text("""
            CREATE TABLE IF NOT EXISTS source_pages (
                space_id uuid, document_id uuid, page_no int, page_text text NOT NULL,
                parse_status text GENERATED ALWAYS AS
                    (CASE WHEN page_text = '' THEN 'scan_empty' ELSE 'ok' END) STORED,
                PRIMARY KEY (space_id, document_id, page_no),
                FOREIGN KEY (space_id, document_id) REFERENCES source_documents ON DELETE CASCADE
            )
        """)
        )
        await db.execute(
            text("""
            ALTER TABLE source_pages ADD COLUMN IF NOT EXISTS label text,
                ADD COLUMN IF NOT EXISTS headings tsvector,
                ADD COLUMN IF NOT EXISTS figure_hashes text[] NOT NULL DEFAULT '{}'
        """)
        )
        await db.execute(
            text("UPDATE source_pages SET label='Page ' || page_no WHERE label IS NULL")
        )
        await db.execute(text("ALTER TABLE source_pages ALTER COLUMN label SET NOT NULL"))
        await db.execute(text("ALTER TABLE source_documents ADD COLUMN IF NOT EXISTS pdf_data bytea, ADD COLUMN IF NOT EXISTS media jsonb, ADD COLUMN IF NOT EXISTS recording bytea"))
        await db.execute(
            text("""
            CREATE TABLE IF NOT EXISTS source_figures (
                space_id uuid, document_id uuid, digest text, mime text NOT NULL, data bytea NOT NULL,
                PRIMARY KEY (space_id, document_id, digest),
                FOREIGN KEY (space_id, document_id) REFERENCES source_documents ON DELETE CASCADE
            )
        """)
        )
        await db.execute(
            text("""
            CREATE TABLE IF NOT EXISTS imported_questions (
                id bigserial PRIMARY KEY, space_id uuid, document_id uuid, page_no int,
                topic text NOT NULL, prompt text NOT NULL, options text[] NOT NULL, answer text NOT NULL,
                FOREIGN KEY (space_id, document_id, page_no) REFERENCES source_pages ON DELETE CASCADE
            )
        """)
        )
        await db.execute(
            text("""
            CREATE TABLE IF NOT EXISTS source_chunks (
                space_id uuid, document_id uuid, page_no int, start_pos int, end_pos int NOT NULL,
                words tsvector NOT NULL,
                PRIMARY KEY (space_id, document_id, page_no, start_pos),
                FOREIGN KEY (space_id, document_id, page_no) REFERENCES source_pages ON DELETE CASCADE
            )
        """)
        )
        await db.execute(
            text("""
            CREATE TABLE IF NOT EXISTS convention_conflicts (
                id bigserial PRIMARY KEY, space_id uuid NOT NULL,
                tail_id uuid NOT NULL, tail_page int NOT NULL, next_id uuid NOT NULL,
                next_page int NOT NULL, active text CHECK (active IN ('tail', 'next_slot')),
                FOREIGN KEY (space_id, tail_id, tail_page) REFERENCES source_pages ON DELETE CASCADE,
                FOREIGN KEY (space_id, next_id, next_page) REFERENCES source_pages ON DELETE CASCADE
            )
            """)
        )
        await db.execute(
            text("CREATE INDEX IF NOT EXISTS source_words ON source_chunks USING gin (words)")
        )
        await db.execute(
            text("""
            ALTER TABLE source_chunks ADD COLUMN IF NOT EXISTS point_id uuid DEFAULT gen_random_uuid() NOT NULL,
                ADD COLUMN IF NOT EXISTS indexed_version uuid
        """)
        )
        await db.execute(
            text("""
            CREATE UNIQUE INDEX IF NOT EXISTS chunk_ids ON source_chunks(space_id, point_id)
        """)
        )
        await db.execute(
            text("""
            CREATE TABLE IF NOT EXISTS chunk_vectors (
                space_id uuid, version uuid, point_id uuid, embedding vector NOT NULL,
                PRIMARY KEY(space_id, version, point_id),
                FOREIGN KEY(space_id, point_id) REFERENCES source_chunks(space_id, point_id) ON DELETE CASCADE
            )
        """)
        )
        await db.execute(
            text("""
            CREATE TABLE IF NOT EXISTS retrieval_state (
                space_id uuid PRIMARY KEY REFERENCES spaces ON DELETE CASCADE,
                settings jsonb NOT NULL
            )
        """)
        )
        await db.execute(
            text("""
            CREATE TABLE IF NOT EXISTS qdrant_slots (
                space_id uuid, version uuid, endpoint text NOT NULL,
                PRIMARY KEY(space_id, version)
            )
        """)
        )
        # Legacy vectors have no provider fingerprint. Preserve them for rollback, never mix them with new points.
        await db.execute(
            text("""
            DO $$ BEGIN
                IF EXISTS (SELECT FROM pg_attribute WHERE attrelid='source_chunks'::regclass
                    AND attname='embedding' AND NOT attisdropped) THEN
                    INSERT INTO chunk_vectors SELECT space_id, space_id, point_id, embedding FROM source_chunks;
                    ALTER TABLE source_chunks DROP COLUMN embedding;
                END IF;
            END $$
        """)
        )

    @staticmethod
    def _fingerprint(embedder):
        return {
            "provider": embedder.provider,
            "endpoint": embedder.endpoint,
            "model": embedder.model,
            "dimension": embedder.dimension,
        }

    async def _settings(self, db, space_id):
        settings = await db.scalar(
            text("SELECT settings FROM retrieval_state WHERE space_id=:space"), {"space": space_id}
        )
        default = self._fingerprint(self.embedder)
        if settings is not None:
            if settings["use_default"]:
                settings["target"] = dict(default, backend="pgvector")
                settings["external"] = default if default["provider"] == "openai" else None
            return settings
        active = dict(default, backend="pgvector")
        return {
            "active": active,
            "use_default": True,
            "target": active,
            "version": str(space_id),
            "external": default if default["provider"] == "openai" else None,
        }

    async def _save_settings(self, db, space_id, settings):
        await db.execute(
            text("""
            INSERT INTO retrieval_state VALUES (:space, CAST(:settings AS jsonb))
            ON CONFLICT(space_id) DO UPDATE SET settings=excluded.settings
        """),
            {"space": space_id, "settings": json.dumps(settings)},
        )

    async def configure_retrieval(self, db, space_id, *, provider, external=None, backend=None):
        await self._changing_materials(db, space_id)
        settings = await self._settings(db, space_id)
        settings["use_default"] = False
        if external:
            settings["external"] = self._fingerprint(external)
        embed = (
            self._fingerprint(LexicalHashEmbedder())
            if provider == "local"
            else settings["external"]
        )
        if not embed:
            raise InvalidMaterial("请先检查并保存嵌入模型")
        target = dict(embed, backend=backend or settings["target"]["backend"])
        if target["backend"] == "qdrant":
            if not self.qdrant:
                raise InvalidMaterial("请先在服务器配置 Qdrant")
            await QdrantHttpAdapter(self.qdrant).collections()
            target["store_endpoint"] = self.qdrant_url
        settings["target"] = target
        if settings["active"]["backend"] != "qdrant" and not await db.scalar(
            text("SELECT 1 FROM source_chunks WHERE space_id=:space LIMIT 1"), {"space": space_id}
        ):
            settings["active"] = target
        await self._save_settings(db, space_id, settings)

    def _embedder(self, index) -> EmbedderPort:
        if index["provider"] == "local":
            return LexicalHashEmbedder()
        if self.embedder.provider == "openai" and index["endpoint"] == self.embedder.endpoint:
            client = self.embedder.client
        else:
            client = self.model_client
        if client is None:
            raise InvalidMaterial("请先配置嵌入服务")
        embedder = OpenAICompatibleEmbedder(client, index["model"], index["dimension"])
        if embedder.endpoint != index["endpoint"]:
            raise InvalidMaterial("服务已变化，请重建索引")
        return embedder

    def _store(self, db, index) -> VectorStorePort:
        if index["backend"] == "pgvector":
            return PgVectorAdapter(db)
        if index["store_endpoint"] != self.qdrant_url:
            raise InvalidMaterial("请恢复原 Qdrant 服务地址以清理旧索引")
        return QdrantHttpAdapter(self.qdrant)

    async def _embed(self, space_id, index, passages, consent):
        if index["backend"] == "qdrant":
            provider = f"{index['endpoint']} · Qdrant {index['store_endpoint']}"
            preview = OutboundConsent(space_id, provider, index["model"], tuple(passages))
            if preview != consent:
                raise ConsentRequired(preview)
            consent = OutboundConsent(space_id, index["endpoint"], index["model"], tuple(passages))
        return await self._embedder(index).embed(space_id, passages, consent)

    async def _publish(self, db, space_id, index, version, passages, consent):
        if not passages:
            return
        vectors = await self._embed(space_id, index, list(passages.values()), consent)
        if index["backend"] == "qdrant":
            # Journal independently so a lost acknowledgement or rolled-back publish remains purgeable.
            async with self.engine.begin() as journal:
                await journal.execute(
                    text("""
                    INSERT INTO qdrant_slots VALUES (:space, :version, :endpoint) ON CONFLICT DO NOTHING
                """),
                    {"space": space_id, "version": version, "endpoint": index["store_endpoint"]},
                )
        await self._store(db, index).publish(
            space_id, version, dict(zip(passages, vectors, strict=True))
        )
        await db.execute(
            text("""
            UPDATE source_chunks SET indexed_version=:version WHERE space_id=:space AND point_id = ANY(:ids)
        """),
            {"version": version, "space": space_id, "ids": list(passages)},
        )

    async def _purge_slots(self, db, space_id, keep):
        slots = await db.execute(
            text("""
            DELETE FROM qdrant_slots WHERE space_id=:space AND version IS DISTINCT FROM CAST(:keep AS uuid)
            RETURNING version, endpoint
        """),
            {"space": space_id, "keep": keep},
        )
        for version, endpoint in slots:
            if endpoint != self.qdrant_url:
                raise InvalidMaterial("请恢复原 Qdrant 地址以清理旧索引")
            await QdrantHttpAdapter(self.qdrant).purge(space_id, version)

    async def reindex(self, space_id, consent):
        from .quiz import allow_index_changes

        try:
            async with self.engine.begin() as db:
                await self._changing_materials(db, space_id)
                await allow_index_changes(db, space_id)
                settings = await self._settings(db, space_id)
                version = uuid4()
                rows = await db.execute(
                    text("""
                    SELECT c.point_id, substr(p.page_text, c.start_pos+1, c.end_pos-c.start_pos)
                    FROM source_chunks c JOIN source_pages p USING(space_id,document_id,page_no)
                    JOIN source_documents d ON c.space_id=d.space_id AND d.id=c.document_id
                    WHERE c.space_id=:space AND NOT (c.page_no = ANY(d.excluded_pages))
                    ORDER BY d.name, c.document_id, c.page_no, c.start_pos
                """),
                    {"space": space_id},
                )
                await self._publish(
                    db, space_id, settings["target"], version, dict(rows.all()), consent
                )
                if settings["active"]["backend"] == "pgvector":
                    await PgVectorAdapter(db).purge(space_id, UUID(settings["version"]))
                settings.update(active=settings["target"], version=str(version))
                await self._save_settings(db, space_id, settings)
                return await self.manifest(space_id, connection=db)
        finally:
            # Re-read the committed pointer under the space lock, including after a failed commit.
            async with self.engine.begin() as db:
                await db.execute(
                    text("SELECT id FROM spaces WHERE id=:space FOR UPDATE"), {"space": space_id}
                )
                committed = await self._settings(db, space_id)
                await self._purge_slots(db, space_id, UUID(committed["version"]))

    async def _index(self, db, space_id, document_id, chunks, consent):
        if not chunks:
            return
        settings = await self._settings(db, space_id)
        await self._save_settings(db, space_id, settings)
        excluded = await db.scalar(
            text("SELECT excluded_pages FROM source_documents WHERE space_id=:space AND id=:id"),
            {"space": space_id, "id": document_id},
        )
        passages = {}
        params = []
        for page, start, end, passage in chunks:
            point = uuid4()
            params.append(
                {
                    "space": space_id,
                    "id": document_id,
                    "page": page,
                    "start": start,
                    "end": end,
                    "terms": " ".join(search_terms(passage)),
                    "point": point,
                }
            )
            if page not in excluded:
                passages[point] = passage
        await db.execute(
            text("""
            INSERT INTO source_chunks(space_id,document_id,page_no,start_pos,end_pos,words,point_id)
            VALUES (:space, :id, :page, :start, :end, to_tsvector('simple', :terms), :point)
        """),
            params,
        )
        await self._publish(
            db, space_id, settings["active"], UUID(settings["version"]), passages, consent
        )

    @staticmethod
    async def query_rewrite(query, previous):
        resolved = re.sub(r"\b(it|its|them|they|that|this)\b|它们?|这个|那个|上述", lambda _: previous, query, flags=re.I)
        if len(resolved) > 500:
            raise ValueError
        return resolved

    async def retrieval_report(self, space_id, cases, k=5):
        golden, results, queries = {}, {}, []
        for i, (query, previous, relevant) in enumerate(cases):
            trace = {}
            hits = await self.search(space_id, query, previous=previous, local_only=True, trace=trace)
            ids = [f"{hit.document_id}:{hit.page}" for hit in hits]
            results[str(i)] = ids
            golden[str(i)] = relevant
            queries.append(dict(trace, pages=ids))
        return dict(evaluate_retrieval(golden, results, k), queries=queries)

    async def search(
        self,
        space_id: UUID,
        query: str,
        *,
        consent: OutboundConsent | None = None,
        chapters: list[str] | None = None,
        local_only: bool = False,
        images: bool = False,
        trace: dict | None = None,
        previous: str = "",
        connection: AsyncConnection | None = None,
    ) -> list[Citation]:
        reason = "original"
        if previous:
            try:
                async with asyncio.timeout(0.2):
                    rewritten = await self.query_rewrite(query, previous)
                if rewritten != query:
                    reason, query = "resolved", rewritten
            except TimeoutError:
                reason = "timeout"
            except (ValueError, HTTPError, OSError):
                reason = "invalid"
        if trace is not None:
            trace.update(rewrite=reason, rerank="no_candidates", original_pages=[], original_scores=[], scores=[])
        terms = search_terms(query)
        if not terms:
            return []
        async with self.engine.connect() if connection is None else nullcontext(connection) as db:
            await db.execute(
                text("SELECT id FROM spaces WHERE id=:space FOR SHARE"), {"space": space_id}
            )
            settings = await self._settings(db, space_id)
            index = settings["active"]
            params = {
                "space": space_id,
                "chapters": chapters,
                "terms": " | ".join(terms),
                "version": UUID(settings["version"]),
            }
            scores = {}
            if not local_only or (index["provider"] == "local" and index["backend"] == "pgvector"):
                eligible = await db.scalars(
                    text("""
                    SELECT c.point_id FROM source_chunks c JOIN source_documents d
                        ON d.space_id = c.space_id AND d.id = c.document_id
                    WHERE c.space_id = :space AND c.indexed_version = :version AND NOT (c.page_no = ANY(d.excluded_pages))
                        AND (CAST(:chapters AS text[]) IS NULL OR d.chapter = ANY(:chapters))
                """),
                    params,
                )
                if ids := eligible.all():
                    (vector,) = await self._embed(space_id, index, [query], consent)
                    scores = await self._store(db, index).search(
                        space_id, UUID(settings["version"]), ids, vector
                    )
            rows = await db.execute(
                _SEARCH, dict(params, points=list(scores), scores=list(scores.values()))
            )
            candidates = rows.mappings().all()
            if not candidates:
                return []
            original = [float(row["score"]) for row in candidates]
            updated = await self.reranker.score(query, [row["passage"] for row in candidates])
            ranked = list(zip(updated if updated is not None else original, candidates))
            ranked.sort(key=lambda pair: -pair[0])
            hits = [Citation(**_source_metadata(row, "document")) for _, row in ranked[:5]]
            if trace is not None:
                trace.update(
                    original_pages=[f"{row['document_id']}:{row['page']}" for row in candidates[:len(hits)]],
                    original_scores=original[:len(hits)],
                    scores=[n for n, _ in ranked[:len(hits)]],
                    rerank="cross_encoder" if updated is not None else "unavailable",
                )
            if images:
                for hit in hits[:2]:
                    data = await db.scalar(text("""
                        SELECT pdf_data FROM source_documents WHERE space_id=:space AND id=:id
                        AND NOT (:page=ANY(excluded_pages))
                    """), {"space": space_id, "id": hit.document_id, "page": hit.page})
                    if data:
                        hit.page_image = await asyncio.to_thread(page_image, data, hit.page)
            return hits

    async def readings(self, space_id: UUID, chapters: list[str], connection: AsyncConnection):
        pages = await connection.execute(
            text("""
                SELECT d.chapter, cardinality(d.excluded_pages)>0 AND d.media IS NULL AS limited,
                       CASE WHEN p.label = 'Node ' || p.page_no THEN ARRAY[p.page_text]
                                       ELSE d.topics END AS topics,
                       p.document_id, d.name AS document, p.page_no AS page,
                       d.pdf_data IS NOT NULL OR d.recording IS NOT NULL AS uploaded,
                       p.page_text, p.label, p.figure_hashes, left(p.page_text, 400) AS passage
                FROM source_pages p JOIN source_documents d
                    ON d.space_id = p.space_id AND d.id = p.document_id
                WHERE p.space_id = :space AND d.chapter = ANY(:chapters)
                  AND p.parse_status = 'ok' AND NOT (p.page_no = ANY(d.excluded_pages))
                ORDER BY array_position(CAST(:chapters AS text[]), d.chapter), d.name, d.id, p.page_no
            """),
            {"space": space_id, "chapters": chapters},
        )
        rows = pages.mappings().all()
        limited = {row.document_id for row in rows if row.limited}
        hidden = {}
        if limited:
            # Reconstruct heading ownership for older imports too. A repeated heading remains visible.
            sources = await connection.execute(text("""
                SELECT d.id, d.name, d.excluded_pages, array_agg(array_to_string(ARRAY(
                    SELECT line FROM unnest(string_to_array(p.page_text, chr(10))) WITH ORDINALITY AS lines(line, n)
                    WHERE btrim(line, chr(9)||chr(13)||' ') <> '' ORDER BY n LIMIT 2
                ), chr(10)) ORDER BY p.page_no) AS headings
                FROM source_documents d JOIN source_pages p ON p.space_id=d.space_id AND p.document_id=d.id
                WHERE d.space_id=:space AND d.id=ANY(:ids)
                GROUP BY d.space_id, d.id
            """), {"space": space_id, "ids": list(limited)})
            for source in sources:
                excluded = set(source.excluded_pages)
                headings = list(_headings(source.name, source.headings))
                visible = {title for n, title in headings if n not in excluded}
                hidden[source.id] = {title for n, title in headings if n in excluded} - visible
        cards = []
        question = None
        for row in rows:
            citation = Citation(**_source_metadata(row, "document"))
            if citation.document.lower().endswith(".md"):
                if question and question.document_id == row.document_id:
                    question.page_text += "\n\n" + row.page_text
                    question.passage = ANSWER_HEADING.split(FRONT_MATTER.sub("", question.page_text), maxsplit=1)[0].rstrip()
                    continue
                citation.passage = FRONT_MATTER.sub("", row.page_text)
                if not row.limited and row.page == 1 and question_page(row.page_text) is not None:
                    question = citation
                    citation.passage = ANSWER_HEADING.split(citation.passage, maxsplit=1)[0].rstrip()
                elif not citation.passage:
                    continue
            topics = [tag for tag in row.topics if tag not in hidden[row.document_id]] if row.limited else row.topics
            cards.append((row.chapter, citation, topics))
        return cards

    async def import_question(self, db, space_id, question):
        await db.execute(
            text("""
                INSERT INTO imported_questions (space_id, document_id, page_no, topic, prompt, options, answer)
                VALUES (:space, :document_id, :page, :topic, :prompt, :options, :answer)
            """),
            {"space": space_id, **question.model_dump()},
        )

    async def question_bank(self, db, space_id, cards):
        sources = {
            (card["citation"]["document_id"], card["citation"]["page"]): card for card in cards
        }
        rows = await db.execute(
            text("SELECT * FROM imported_questions WHERE space_id = :space ORDER BY id"),
            {"space": space_id},
        )
        questions = [
            {
                "id": f"imported-{q.id}",
                "topic": q.topic,
                "chapter": card["title"],
                "prompt": q.prompt,
                "options": q.options,
                "answer": q.answer,
                "verification_status": "user_confirmed",
                "provenance": "imported",
                "citation": {**card["citation"], "document_id": str(q.document_id)},
                "explanation": "按导入时确认的答案判分，请结合原文核对。",
                "hints": ["先找出题目中的已知条件。", "结合原文，逐项核对条件与结论。"],
            }
            for q in rows
            if (card := sources.get((q.document_id, q.page_no))) and q.topic in card["topics"]
        ]
        confirmed = {(q["citation"]["document_id"], q["prompt"]) for q in questions}
        for (doc, _), card in sources.items():
            citation = card["citation"]
            if not citation["document"].lower().endswith(".md"):
                continue
            parsed = question_page(citation["page_text"])
            if not parsed:
                continue
            prompt, options, answer = parsed
            if (not prompt or len(set(options)) != 4 or not answer or "![" in citation["passage"]
                    or (str(doc), prompt) in confirmed):
                continue
            questions.append({
                "id": f"{doc}:{hashlib.sha256(citation['page_text'].encode()).hexdigest()}:bank",
                "topic": card["topic"], "chapter": card["title"], "prompt": prompt,
                "options": options, "answer": answer, "verification_status": "unverified",
                "provenance": "imported", "citation": {**citation, "document_id": str(doc)},
                "explanation": "请对照原始题库核验参考答案。", "hints": [],
            })
        return questions

    async def manifest(self, space_id: UUID, *, connection: AsyncConnection | None = None):
        async with self.engine.connect() if connection is None else nullcontext(connection) as db:
            documents = await self.documents(space_id, connection=db)
            entries = [
                {
                    "name": doc.name,
                    "units": doc.page_count,
                    "scan_pages": doc.scan_pages,
                    "parse_status": "scan_empty"
                    if len(doc.scan_pages) == doc.page_count
                    else "partial"
                    if doc.scan_pages
                    else "ok",
                }
                for doc in documents
            ]
            settings = await self._settings(db, space_id)
            pending = settings["active"] != settings["target"] or await db.scalar(
                text("""
                SELECT 1 FROM source_chunks c JOIN source_documents d
                    ON d.space_id=c.space_id AND d.id=c.document_id
                WHERE c.space_id=:space AND NOT (c.page_no = ANY(d.excluded_pages))
                    AND c.indexed_version IS DISTINCT FROM :version LIMIT 1
            """),
                {"space": space_id, "version": UUID(settings["version"])},
            )
            return dict(
                settings,
                count=len(entries),
                documents=entries,
                qdrant=self.qdrant_url,
                index_health="needs_reindex" if pending else "ready",
            )

    async def documents(
        self, space_id: UUID, *, connection: AsyncConnection | None = None
    ) -> list[SourceDocument]:
        async with self.engine.connect() if connection is None else nullcontext(connection) as db:
            rows = await db.execute(
                text("""
                SELECT d.id,d.name,d.chapter,d.topics,d.page_count,d.excluded_pages,d.media,
                    d.pdf_data IS NOT NULL OR d.recording IS NOT NULL AS uploaded, ARRAY(
                    SELECT page_no FROM source_pages p
                    WHERE p.space_id = d.space_id AND p.document_id = d.id
                        AND parse_status = 'scan_empty' ORDER BY page_no
                ) AS scan_pages, ARRAY(
                    SELECT label FROM source_pages p
                    WHERE p.space_id = d.space_id AND p.document_id = d.id ORDER BY page_no
                ) AS unit_labels, (
                    SELECT json_agg(CASE WHEN page_no = ANY(d.excluded_pages)
                        THEN '{}'::text[] ELSE figure_hashes END ORDER BY page_no)
                    FROM source_pages p WHERE p.space_id=d.space_id AND p.document_id=d.id
                ) AS figure_hashes, (
                    SELECT count(*) FROM source_chunks c
                    WHERE c.space_id=d.space_id AND c.document_id=d.id AND indexed_version IS NOT NULL
                ) AS indexed_chunks, (
                    SELECT sum(cardinality(figure_hashes)) FROM source_pages p
                    WHERE p.space_id=d.space_id AND p.document_id=d.id
                ) AS figure_count
                FROM source_documents d WHERE d.space_id = :space ORDER BY name, id
            """),
                {"space": space_id},
            )
            return [SourceDocument(**_source_metadata(row, "name")) for row in rows.mappings()]

    async def delete_document(self, space_id: UUID, document_id: UUID, *, connection=None):
        async with self.engine.begin() if connection is None else nullcontext(connection) as db:
            await self._changing_materials(db, space_id)
            settings = await self._settings(db, space_id)
            if settings["active"]["backend"] == "qdrant":
                version = UUID(settings["version"])
                points = await db.scalars(
                    text("""
                    SELECT point_id FROM source_chunks WHERE space_id=:space AND document_id=:id
                        AND indexed_version=:version
                """),
                    {"space": space_id, "id": document_id, "version": version},
                )
                if ids := points.all():
                    await self._store(db, settings["active"]).remove(space_id, version, ids)
            removed = await db.execute(
                text("""
                DELETE FROM source_documents WHERE space_id = :space AND id = :id RETURNING id
            """),
                {"space": space_id, "id": document_id},
            )
            if removed.first() is None:
                raise MissingMaterial("学习资料不存在")
            await self._forget_generated(db, space_id, document_id)

    async def delete_space(self, space_id: UUID):
        async with self.engine.begin() as db:
            await self._changing_materials(db, space_id)
            await self._purge_slots(db, space_id, None)
            removed = await db.execute(
                text("DELETE FROM spaces WHERE id = :space RETURNING id"), {"space": space_id}
            )
            if removed.first() is None:
                raise MissingMaterial("学习空间不存在")
            saver = await checkpointer(db)
            await saver.adelete_thread(str(space_id))
            await saver.adelete_thread("tutor/" + str(space_id))

    @staticmethod
    async def _changing_materials(db, space_id):
        # Serialize source changes with review, dispatch and final generated-card writes.
        chapter = await db.scalar(
            text("SELECT chapter FROM spaces WHERE id = :id FOR UPDATE"), {"id": space_id}
        )
        if chapter is None:
            raise MissingMaterial("学习空间不存在")
        await db.execute(text("DELETE FROM tutor_requests WHERE space_id = :id"), {"id": space_id})
        return chapter

    @staticmethod
    async def _forget_generated(db, space_id, document_id, pages=None):
        def depends(question):
            source = question.get("citation", {})
            return source.get("document_id") == str(document_id) and (
                pages is None or source["page"] in pages
            )

        batches = await db.execute(
            text("SELECT id, questions FROM submission_batches WHERE space_id = :space"),
            {"space": space_id},
        )
        for batch in batches:
            if not any(map(depends, batch.questions)):
                continue
            for q in batch.questions:
                if depends(q):
                    q.pop("citation")
                    for field in ("explanation", "hints", "script", "submitted_prompt", "doubts"):
                        q.pop(field, None)
                    q.update(prompt="题源已删除", options=[], answer=None)
            await db.execute(
                text("UPDATE submission_batches SET questions = CAST(:qs AS jsonb) WHERE id = :id"),
                {"id": batch.id, "qs": json.dumps(batch.questions)},
            )
        draft = (
            await db.execute(
                text("""
            SELECT d.questions, d.sheet, b.id FROM quiz_drafts d LEFT JOIN submission_batches b
                USING (space_id, batch_token) WHERE d.space_id = :space FOR UPDATE OF d
            """),
                {"space": space_id},
            )
        ).first()
        if draft and any(map(depends, draft.questions)):
            saver = await checkpointer(db)
            await saver.adelete_thread(str(space_id))
            retained = [q for q in draft.questions if not depends(q)]
            if draft.id or not retained:
                await db.execute(
                    text("DELETE FROM quiz_drafts WHERE space_id = :space"), {"space": space_id}
                )
            else:
                # Rotate the token so stale clients cannot shift answers onto different questions.
                entries = re.split(r"\r\n|[,，\r\n]", draft.sheet)
                sheet = ",".join(
                    value
                    for i, value in enumerate(entries)
                    if i >= len(draft.questions) or not depends(draft.questions[i])
                )
                await db.execute(
                    text("""UPDATE quiz_drafts SET batch_token = :token, questions = CAST(:qs AS jsonb),
                        sheet = :sheet, revision = 0 WHERE space_id = :space"""),
                    {
                        "space": space_id,
                        "token": uuid4(),
                        "qs": json.dumps(retained),
                        "sheet": sheet,
                    },
                )
        data = await db.scalar(
            text("SELECT state FROM practice_sessions WHERE space_id = :space FOR UPDATE"),
            {"space": space_id},
        )
        if not data:
            return
        for bucket in ("cards", "sprint_cards"):
            cards = data.get(bucket, {})
            for key, card in list(cards.items()):
                if depends(card.get("question", {})):
                    del cards[key]
        await db.execute(
            text(
                "UPDATE practice_sessions SET state = CAST(:state AS jsonb) WHERE space_id = :space"
            ),
            {"space": space_id, "state": json.dumps(data)},
        )

    async def page(self, space_id: UUID, document_id: UUID, page: int) -> Citation:
        async with self.engine.connect() as db:
            rows = await db.execute(
                text("""
                    SELECT p.document_id, d.name AS document, p.page_no AS page,
                        d.pdf_data IS NOT NULL OR d.recording IS NOT NULL AS uploaded,
                        p.label, p.figure_hashes, p.page_text, p.page_text AS passage
                    FROM source_pages p JOIN source_documents d
                        ON d.space_id=p.space_id AND d.id=p.document_id
                    WHERE p.space_id=:space AND p.document_id=:id AND p.page_no=:page
                        AND NOT (p.page_no = ANY(d.excluded_pages))
                """),
                {"space": space_id, "id": document_id, "page": page},
            )
            row = rows.mappings().one_or_none()
        if row is None:
            raise MissingMaterial("找不到可用的资料页")
        return Citation(**_source_metadata(row, "document"))

    async def crop(self, space_id: UUID, document_id: UUID, page: int, digest: str):
        async with self.engine.connect() as db:
            row = (await db.execute(text("""
                SELECT d.pdf_data FROM source_documents d JOIN source_pages p
                  ON d.space_id=p.space_id AND d.id=p.document_id
                WHERE p.space_id=:space AND p.document_id=:id AND p.page_no=:page
                  AND :digest = ANY(p.figure_hashes) AND NOT (p.page_no = ANY(d.excluded_pages))
            """), {"space": space_id, "id": document_id, "page": page, "digest": digest})).one_or_none()
        if row is None:
            raise MissingMaterial("找不到可用的插图")
        if row.pdf_data is not None:
            crop = await asyncio.to_thread(pdf_crop, row.pdf_data, page, digest)
            if crop is not None:
                return crop
        return {"box": None, "src": await self.figure(space_id, document_id, page, digest)}

    async def figure(self, space_id: UUID, document_id: UUID, page: int, digest: str) -> str:
        async with self.engine.connect() as db:
            row = (
                await db.execute(
                    text("""
                    SELECT f.mime, f.data FROM source_figures f
                    JOIN source_pages p USING (space_id, document_id)
                    JOIN source_documents d ON d.space_id=p.space_id AND d.id=p.document_id
                    WHERE f.space_id=:space AND f.document_id=:id AND p.page_no=:page
                        AND f.digest=:digest AND f.digest = ANY(p.figure_hashes)
                        AND NOT (p.page_no = ANY(d.excluded_pages))
                """),
                    {"space": space_id, "id": document_id, "page": page, "digest": digest},
                )
            ).one_or_none()
        if row is None:
            raise MissingMaterial("找不到可用的插图")
        if hashlib.sha256(row.data).hexdigest() != digest:
            raise InvalidMaterial("插图校验失败，请重新导入。")
        return f"data:{row.mime};base64,{base64.b64encode(row.data).decode()}"

    async def ingest(
        self,
        space_id: UUID,
        name: str,
        content: str | bytes,
        *,
        consent: OutboundConsent | None = None,
        stages: asyncio.Queue | None = None,
        track: "Track | None" = None,
        connection: AsyncConnection | None = None,
        replacing: UUID | None = None,
    ) -> SourceDocument:
        name = name.strip()
        if isinstance(content, bytes) and (track is None or track.source == "local"):
            name = file_label(name)
        if not re.fullmatch(r"[^\x00-\x1f\x7f]{1,255}", name):
            raise InvalidMaterial("请填写有效的资料名称")
        if stages is not None:
            stages.put_nowait("parsing")
        if track:
            units = []
            for cue in track.cues:
                hours, seconds = divmod(int(cue.start), 3600)
                label = f"{hours:02}:{seconds//60:02}:{seconds%60:02}"
                units.append(Unit(label, cue.text))
        else:
            units = await asyncio.to_thread(parse, name, content)
        if stages is not None:
            stages.put_nowait("extracting")
        anchors, figures = await asyncio.to_thread(extract_figures, units)
        if stages is not None:
            stages.put_nowait("chunking")
        pages = [unit.text for unit in units]
        # Captions can later be excluded, so they must not become document metadata.
        headings = [title for _, title in _headings(name, [name] if track else pages)]
        chapter = headings[0] if headings else (name.removesuffix(".pdf") or name)[:80]
        topics = list(dict.fromkeys(headings if units[0].branch else headings[1:] or headings))
        chunks = await asyncio.to_thread(list, _passages(enumerate(pages, 1)))
        if stages is not None:
            stages.put_nowait("indexing")
        document = SourceDocument(
            id=uuid4(), media=track.metadata() if track else None,
            name=name,
            chapter=chapter,
            topics=topics,
            page_count=len(pages),
            unit_labels=[u.label for u in units],
            figure_hashes=anchors,
            indexed_chunks=len(chunks),
            figure_count=sum(map(len, anchors)),
            excluded_pages=[],
            scan_pages=[i for i, page in enumerate(pages, 1) if not page],
        )
        async with self.engine.begin() if connection is None else nullcontext(connection) as db:
            active_chapter = await self._changing_materials(db, space_id)
            if name.lower().endswith(".md") and question_page(pages[0]) is not None:
                document.chapter = active_chapter
                document.topics = [active_chapter]
            unchanged = set()
            if replacing:
                document.id = replacing
                params = {"space": space_id, "doc": replacing}
                previous = await db.execute(text("""
                    SELECT page_no, page_text, label, figure_hashes FROM source_pages
                    WHERE space_id=:space AND document_id=:doc
                """), params)
                changed = []
                for number, body, label, hashes in previous:
                    i = number - 1
                    if i < len(units) and (body, label, hashes) == (pages[i], units[i].label, anchors[i]):
                        unchanged.add(number)
                    else:
                        changed.append(number)
                if changed:
                    await self._forget_generated(db, space_id, replacing, changed)
                    await db.execute(text("""
                        DELETE FROM source_pages WHERE space_id=:space AND document_id=:doc
                            AND page_no=ANY(:changed)
                    """), dict(params, changed=changed))
                chunks = [chunk for chunk in chunks if chunk[0] not in unchanged]
            added = await db.execute(
                text("""
                INSERT INTO source_documents (space_id, id, name, chapter, topics, page_count, pdf_data, media, recording)
                SELECT id, :id, :name, :chapter, :topics, :page_count, :pdf, CAST(:track AS jsonb), :recording FROM spaces
                WHERE id = :space FOR KEY SHARE
                ON CONFLICT (space_id, id) DO UPDATE SET page_count=EXCLUDED.page_count,
                    excluded_pages=ARRAY(SELECT n FROM unnest(source_documents.excluded_pages) n
                                         WHERE n<=EXCLUDED.page_count)
                RETURNING id
            """),
                {"space": space_id, **document.model_dump(),
                 "track": json.dumps(document.media) if track else None,
                 "recording": content if track and content else None,
                 "pdf": content if not track and isinstance(content, bytes) and content.startswith(b"%PDF") else None},
            )
            if added.first() is None:
                raise MissingMaterial("学习空间不存在")
            if len(unchanged) == len(pages):
                return document
            await db.execute(
                text("""
                INSERT INTO source_pages (space_id, document_id, page_no, page_text, label, figure_hashes, headings)
                VALUES (:space, :id, :page, :body, :label, :hashes, to_tsvector('simple', :heading))
            """),
                [
                    {
                        "space": space_id,
                        "id": document.id,
                        "page": number,
                        "body": page,
                        "label": document.unit_labels[number - 1],
                        "hashes": anchors[number - 1],
                        "heading": " ".join(search_terms(document.unit_labels[number - 1].partition(" · ")[2])),
                    }
                    for number, page in enumerate(pages, 1) if number not in unchanged
                ],
            )
            if figures:
                await db.execute(
                    text("""
                        INSERT INTO source_figures (space_id, document_id, digest, mime, data)
                        VALUES (:space, :id, :digest, :mime, :data)
                    """),
                    [
                        {
                            "space": space_id,
                            "id": document.id,
                            "digest": digest,
                            "mime": mime,
                            "data": data,
                        }
                        for digest, (mime, data) in figures.items()
                    ],
                )
            await self._index(db, space_id, document.id, chunks, consent)
        return document

    async def supplement(
        self,
        space_id: UUID,
        document_id: UUID,
        page: int,
        body: str,
        *,
        consent: OutboundConsent | None = None,
    ):
        if not body.strip() or "\x00" in body:
            raise InvalidMaterial("请提供非空的有效正文")
        async with self.engine.begin() as db:
            await self._changing_materials(db, space_id)
            changed = await db.execute(
                text("""
                UPDATE source_pages SET page_text = :body WHERE space_id = :space
                    AND document_id = :id AND page_no = :page AND parse_status = 'scan_empty'
                RETURNING page_no
            """),
                {"space": space_id, "id": document_id, "page": page, "body": body.strip()},
            )
            if changed.first() is None:
                raise InvalidMaterial("只能补录当前资料中尚未解析的页")
            await self._index(
                db, space_id, document_id, list(_passages([(page, body.strip())])), consent
            )

    async def revise(
        self,
        space_id: UUID,
        document_id: UUID,
        chapter: str | None,
        topics: list[str] | None,
        excluded_pages: list[int],
    ):
        if any(type(page) is not int or not 1 <= page <= 2**31 - 1 for page in excluded_pages):
            raise InvalidMaterial("排除页必须是资料中的有效页码")
        async with self.engine.begin() as db:
            await self._changing_materials(db, space_id)
            changed = await db.execute(
                text("""
                UPDATE source_documents SET chapter = COALESCE(:chapter, chapter),
                    topics = COALESCE(:topics, topics),
                    excluded_pages = :excluded
                WHERE space_id = :space AND id = :id AND page_count >= :last
                RETURNING id
            """),
                {
                    "space": space_id,
                    "id": document_id,
                    "chapter": chapter,
                    "topics": topics,
                    "excluded": sorted(set(excluded_pages)),
                    "last": max(excluded_pages, default=0),
                },
            )
            if changed.first() is None:
                raise InvalidMaterial("资料不存在或排除页超出范围")
            if excluded_pages:
                await self._forget_generated(db, space_id, document_id, excluded_pages)
                await db.execute(
                    text("""
                    INSERT INTO convention_conflicts (space_id, tail_id, tail_page, next_id, next_page)
                    SELECT DISTINCT space_id, tail_id, tail_page, next_id, next_page
                    FROM convention_conflicts WHERE space_id = :space AND
                        ((tail_id = :id AND tail_page = ANY(:pages))
                        OR (next_id = :id AND next_page = ANY(:pages)))
                    """),
                    {"space": space_id, "id": document_id, "pages": excluded_pages},
                )
