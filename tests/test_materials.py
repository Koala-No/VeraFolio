import base64
import json
from pathlib import Path
from uuid import uuid4

import pymupdf
import pytest
from conftest import events, workbench_client
from httpx import ASGITransport, AsyncClient, MockTransport, Response

from course import create_app
from fake_llm import DeterministicFakeLLM
from verafolio.vault import OpenAICompatibleEmbedder
from scripts.ingestion_fixtures import generate


@pytest.fixture
async def client(database_url):
    app = create_app(database_url)
    async with (
        app.router.lifespan_context(app),
        AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as http,
    ):
        yield http


async def test_excluded_headings_leave_reading_quiz_and_research_until_restored(database_url):
    def offline(request):
        pytest.fail("An excluded topic cannot reach the external provider")

    async with workbench_client(database_url, public_transport=MockTransport(offline)) as client:
        state = await client.post("/api/spaces", json={"subject": "Ocean", "chapter": "Waves"})
        root = "/api/spaces/" + state.json()["id"]
        response = await client.post(root + "/documents", json={
            "name": "Ocean.md",
            "text": "# Waves\nSurface currents\n\n## Hidden lagoon\nPrivate page.\n\n## Surface currents\nAnother paragraph.",
        })
        doc = response.json()
        assert doc["page_count"] == 3
        assert doc["topics"] == ["Surface currents", "Hidden lagoon"]
        path = root + "/documents/" + doc["id"]
        search = {"topic": "Hidden lagoon", "query": "ocean currents"}
        preview = (await client.post(root + "/frontier", json=search)).json()["preview"]
        assert (await client.patch(path, json={"excluded_pages": [2, 3]})).status_code == 204
        state = (await client.get(root)).json()
        assert state["cards"][0]["topics"] == ["Surface currents"]
        assert state["quiz_topics"] == {"Waves": ["Surface currents"]}
        assert (await client.get(root + "/frontier")).json() == [{"topic": "Surface currents", "reason": "unverified"}]
        assert (await client.post(root + "/frontier", json=dict(search, consent=preview))).status_code == 409
        await client.patch(path, json={"excluded_pages": []})
        assert (await client.get(root)).json()["quiz_topics"]["Waves"] == doc["topics"]
        custom = {"chapter": "Waves", "excluded_pages": [2], "topics": ["Teacher notes"]}
        assert (await client.patch(path, json=custom)).status_code == 204
        assert (await client.get(root)).json()["quiz_topics"]["Waves"] == ["Teacher notes"]


async def test_t01_follow_up_never_cites_an_excluded_page_and_keeps_the_reading_spot(client):
    sample = (await client.get("/api/spaces")).json()[0]["id"]
    url = f"/api/spaces/{sample}"
    await client.patch(url, json={"position": 2})
    result = await client.post(
        f"{url}/documents",
        json={
            "name": "我的讲义",
            "text": "模拟卷第一版\nrear 指向尾元素\n\n循环队列\nrear 指向下一个空位",
        },
    )
    assert result.status_code == 201
    document = result.json()
    assert document["page_count"] == 2
    path = f"{url}/documents/{document['id']}"
    draft = {"chapter": "队列", "topics": ["队尾位置"], "excluded_pages": [1]}
    assert (await client.patch(path, json=draft)).status_code == 204
    listed = await client.get(f"{url}/documents")
    assert listed.headers["cache-control"] == "no-store"
    assert listed.json() == [{**document, **draft}]
    result = await client.post(f"{url}/search", json={"query": "rear 指向哪里？"})
    assert result.status_code == 200
    assert result.headers["cache-control"] == "no-store"
    assert result.json() == [
        {
            "document_id": document["id"],
            "document": "我的讲义",
            "page": 2,
            "label": "Page 2",
            "figure_hashes": [],
            "passage": "rear 指向下一个空位",
            "page_text": "循环队列\nrear 指向下一个空位",
        }
    ]
    assert (await client.get(url)).json()["position"] == 2


async def test_scanned_pdf_page_can_be_supplemented_and_found_by_its_original_page_number(client):
    sample = (await client.get("/api/spaces")).json()[0]["id"]
    url = f"/api/spaces/{sample}"
    with pymupdf.open() as pdf:
        pdf.new_page().insert_text((40, 50), "Chapter 1")
        pdf.new_page()
        uploaded = await client.post(
            f"{url}/documents/pdf",
            files={
                "file": ("教材.pdf", pdf.tobytes(), "application/pdf"),
            },
        )
    assert uploaded.status_code == 201
    doc = uploaded.json()
    assert doc["name"] == "教材.pdf"
    assert doc["page_count"] == 2
    assert doc["scan_pages"] == [2]
    page = f"{url}/documents/{doc['id']}/pages/2"
    assert (await client.put(page, json={"text": "循环队列的有效容量为 N − 1"})).status_code == 204
    assert (await client.put(page, json={"text": "覆盖"})).status_code == 422
    assert (await client.get(f"{url}/documents")).json()[0]["scan_pages"] == []
    (hit,) = (await client.post(f"{url}/search", json={"query": "有效容量"})).json()
    assert hit["page"] == 2
    assert hit["passage"] == "循环队列的有效容量为 N − 1"


async def test_t08_same_name_deletion_purges_only_the_selected_document_or_space_after_restart(
    client,
    database_url,
):
    sample = (await client.get("/api/spaces")).json()[0]["id"]
    other = (await client.post("/api/spaces", json={"subject": "数学", "chapter": "数列"})).json()[
        "id"
    ]
    first, second = [f"/api/spaces/{space}" for space in (sample, other)]
    await client.patch(first, json={"position": 2})
    documents = []
    for url, body in [(first, "判空判满"), (second, "等差数列"), (second, "等比数列")]:
        document = await client.post(f"{url}/documents", json={"name": "真题", "text": body})
        documents.append(document.json()["id"])
    stale = f"{first}/documents/{documents[1]}"
    assert (await client.delete(stale)).status_code == 404
    assert (await client.delete(f"{second}/documents/{documents[1]}")).status_code == 204
    assert (await client.post(f"{second}/search", json={"query": "等差"})).json() == []
    assert (await client.delete(first)).status_code == 204
    restarted = create_app(database_url)
    async with (
        restarted.router.lifespan_context(restarted),
        AsyncClient(transport=ASGITransport(app=restarted), base_url="http://test") as http,
    ):
        assert (await http.get(first)).status_code == 404
        assert (await http.get(f"{first}/documents")).status_code == 404
        assert (await http.get(f"{first}/steps/2")).status_code == 404
        assert (await http.post(f"{first}/search", json={"query": "判空"})).status_code == 404
        assert (
            await http.post(f"{first}/documents", json={"name": "补录", "text": "判空"})
        ).status_code == 404
        (remaining,) = (await http.get(f"{second}/documents")).json()
        assert remaining["id"] == documents[2]
        (hit,) = (await http.post(f"{second}/search", json={"query": "等比数列"})).json()
        assert hit["passage"] == "等比数列"
        assert (await http.delete(second)).status_code == 204
        assert (await http.get("/api/spaces")).json() == []


async def test_question_markdown_preserves_options_and_locks_retrieval_until_submission(client):
    text = (Path(__file__).parents[1] / "web/tests/banks/11408/q001.md").read_text(encoding="utf-8")
    text = text.replace("## 参考答案\nB", "## 参考答案：B")
    space = await client.post("/api/spaces", json={"subject": "考研", "chapter": "队列"})
    root = "/api/spaces/" + space.json()["id"]
    doc = await client.post(root + "/documents", json={"name": "q001.md", "text": text})
    assert doc.json()["page_count"] == 1
    response = await client.patch(root, json={"study_mode": "direct_test"})
    assert response.status_code == 200, response.text
    quiz = response.json()
    assert quiz["questions"], response.text
    (question,) = quiz["questions"]
    assert question["options"] == ["3", "4", "5", "6"]
    assert "容量减一" not in response.text and "doc_type" not in response.text
    assert (await client.get(root + "/retrieval")).json()["quiz_pending"]
    for blocked in (
        await client.patch(root, json={"study_mode": "learn_then_test"}),
        await client.patch(root, json={"position": 0}),
        await client.put(root + "/retrieval", json={"backend": "pgvector", "provider": "local"}),
        await client.post(root + "/retrieval", json={}),
    ):
        assert blocked.status_code == 409 and "容量减一" not in blocked.text, blocked.text
    batch = {**quiz["draft"], "sheet": "B", "confirm_submission": True}
    result = await client.post(root + "/submissions", json=batch)
    assert result.status_code == 200, result.text
    assert result.json()["attempts"][0]["correct"] is None
    assert "quiz_pending" not in (await client.get(root + "/retrieval")).json()


async def test_unsubmitted_quiz_does_not_offer_answer_bearing_search_or_document_drafts(client):
    sample = (await client.get("/api/spaces")).json()[0]["id"]
    url = f"/api/spaces/{sample}"
    await client.post(f"{url}/documents", json={"name": "押题", "text": "秘密答案"})
    await client.patch(url, json={"study_mode": "direct_test"})
    for result in [
        await client.post(f"{url}/search", json={"query": "答案"}),
        await client.get(f"{url}/documents"),
    ]:
        assert result.status_code == 409
        assert "秘密答案" not in result.text
    await client.patch(url, json={"study_mode": "learn_then_test"})
    assert (await client.get(f"{url}/documents")).status_code == 200
    added = await client.post(
        f"{url}/documents", json={"name": "附录", "text": "秘密答案\n判空条件"}
    )
    assert added.status_code == 201 and "秘密答案" not in added.text
    listed = await client.get(f"{url}/documents")
    assert {doc["name"] for doc in listed.json()} == {"押题", "附录"}
    assert "秘密答案" not in listed.text and "判空条件" not in listed.text
    restored = (await client.patch(url, json={"study_mode": "direct_test"})).json()
    batch = {**restored["draft"], "sheet": "A,B,D,C,B", "confirm_submission": True}
    assert (await client.post(url + "/submissions", json=batch)).status_code == 200
    assert "秘密答案" in (await client.get(f"{url}/documents")).text


async def test_invalid_materials_leave_no_partial_import_and_keep_valid_drafts_editable(client):
    sample = (await client.get("/api/spaces")).json()[0]["id"]
    url = f"/api/spaces/{sample}"
    documents = f"{url}/documents"
    for name, text in [(" ", "前言"), ("讲义", " "), ("个人\x00讲义", "正文")]:
        assert (await client.post(documents, json={"name": name, "text": text})).status_code == 422
    bad = await client.post(f"{documents}/pdf", files={"file": ("文件.pdf", b"invalid")})
    assert bad.status_code == 422
    assert "PDF" in bad.json()["detail"]
    assert (await client.post(f"{url}/search", json={"query": " "})).status_code == 422
    assert (await client.get(documents)).json() == []
    saved = (
        await client.post(documents, json={"name": " 小结 ", "text": "章节\n" + "题" * 200})
    ).json()
    assert saved["name"] == "小结"
    patch = {key: saved[key] for key in ("chapter", "topics", "excluded_pages")}
    path = f"{documents}/{saved['id']}"
    assert (await client.patch(path, json=patch)).status_code == 204
    for invalid in [
        {"chapter": " "},
        {"topics": [""]},
        {"excluded_pages": [2]},
        {"excluded_pages": [True]},
    ]:
        assert (await client.patch(path, json={**patch, **invalid})).status_code == 422
    assert (await client.get(documents)).json() == [saved]


async def test_remote_import_is_blocked_before_sending_and_returns_the_exact_preview(database_url):
    def forbidden(request):
        pytest.fail("未授权资料不得外发")

    async with AsyncClient(
        base_url="https://reader:PRIVATE@provider.test/v1/?token=PRIVATE",
        headers={"Authorization": "Bearer PRIVATE"},
        transport=MockTransport(forbidden),
    ) as provider:
        app = create_app(database_url, embedder=OpenAICompatibleEmbedder(provider, "model"))
        async with (
            app.router.lifespan_context(app),
            AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as http,
        ):
            sample = (await http.get("/api/spaces")).json()[0]["id"]
            url = f"/api/spaces/{sample}/documents"
            response = await http.post(url, json={"name": "讲义", "text": "队尾\n判满"})
            assert response.status_code == 403
            assert response.headers["cache-control"] == "no-store"
            assert response.json()["preview"] == {
                "provider": "https://provider.test/v1/",
                "model": "model",
                "space_id": sample,
                "passages": ["队尾", "判满"],
            }
            assert "PRIVATE" not in response.text
            assert (await http.get(url)).json() == []


async def test_embedding_consent_is_scoped_to_the_exact_operation_and_separate_from_tutoring(
    database_url,
):
    sent = []

    def provider(request):
        payload = json.loads(request.content)
        sent.append(payload["input"])
        return Response(
            200,
            json={
                "data": [
                    {"index": i, "embedding": [1.0] * 1024} for i in range(len(payload["input"]))
                ]
            },
        )

    async with (
        AsyncClient(base_url="https://provider.test/v1/", transport=MockTransport(provider)) as api,
        workbench_client(
            database_url,
            llm=DeterministicFakeLLM(),
            embedder=OpenAICompatibleEmbedder(api, "embed"),
        ) as client,
    ):
        sample = (await client.get("/api/spaces")).json()[0]["id"]
        url = f"/api/spaces/{sample}"
        paste = {"name": "讲义", "text": "栈与队列\n循环队列"}
        dry = await client.post(url + "/documents", json=paste)
        preview = dry.json()["preview"]
        for mutation in (
            {"space_id": str(uuid4())},
            {"passages": ["栈与队列"]},
            {"model": "other"},
            {"provider": "https://other.test/"},
        ):
            bad = {**paste, "embedding_consent": {**preview, **mutation}}
            assert (await client.post(url + "/documents", json=bad)).status_code == 403
        assert sent == []
        approved = {**paste, "embedding_consent": preview}
        assert (await client.post(url + "/documents", json=approved)).status_code == 201
        query = {"query": "循环队列"}
        assert (await client.post(url + "/tutor/preview", json=query)).status_code == 200
        assert not (await client.get(url)).json()["outbound_consent"]
        search = await client.post(url + "/search", json=query)
        assert search.status_code == 403 and sent == [["栈与队列", "循环队列"]]
        confirmed = {**query, "embedding_consent": search.json()["preview"]}
        assert (await client.post(url + "/search", json=confirmed)).json()[0]["page"] == 1
        assert sent == [["栈与队列", "循环队列"], ["循环队列"]]


async def test_stream_import_events_follow_the_file_and_retry_preserves_its_neighbor(client):
    sample = (await client.get("/api/spaces")).json()[0]["id"]
    url = f"/api/spaces/{sample}/documents"

    async def upload(name, body):
        return events(await client.post(url + "/stream", files={"file": (name, body)}))

    stream = await upload("first.md", b"Ocean\n\nMoon")
    assert stream[:-1] == [
        ("stage", stage) for stage in ("reading", "parsing", "extracting", "chunking", "indexing")
    ]
    event, doc = stream[-1]
    assert event == "ready"
    assert (doc["page_count"], doc["figure_count"], doc["indexed_chunks"]) == (2, 0, 2)
    for name in ("second.pptx", "second.dat", "second.md", "broken.txt"):
        result = await upload(name, b"\xff")
        assert result[-1][0] == "failed" and result[-1][1]
    assert (await client.get(url)).json() == [doc]
    for encoding in ("utf-8-sig", "utf-16", "gb18030"):
        event, text = (await upload(encoding + ".TXT", "云层\n\n潮汐".encode(encoding)))[-1]
        assert event == "ready" and text["page_count"] == 2
    assert (await upload("binary.txt", b"\x00hello"))[-1][0] == "failed"
    assert (await upload("second.md", b"Tides"))[-1][0] == "ready"
    assert (await client.get(url)).json()[0] == doc
    assert (await client.post(f"/api/spaces/{sample}/search", json={"query": "Moon"})).json()[0][
        "document_id"
    ] == doc["id"]


async def test_citation_and_figure_routes_share_quiz_and_exclusion_filters(client, tmp_path):
    generate(tmp_path)
    sample = (await client.get("/api/spaces")).json()[0]["id"]
    url = f"/api/spaces/{sample}"
    files = {"file": ("deck.pptx", (tmp_path / "lesson.pptx").read_bytes())}
    event, doc = events(await client.post(url + "/documents/stream", files=files))[-1]
    assert event == "ready"
    (digest,) = doc["figure_hashes"][0]
    document = f"{url}/documents/{doc['id']}"
    page = document + "/pages/1"
    image = f"{page}/figures/{digest}"
    citation = (await client.get(page)).json()
    assert citation["label"] == "Slide 1" and citation["figure_hashes"] == [digest]
    assert citation["page_text"] == "Diagram of tides"
    assert (await client.get(image)).json().startswith("data:image/png;base64,")
    await client.patch(document, json={"excluded_pages": [1]})
    assert (await client.get(url + "/documents")).json()[0]["figure_hashes"] == [[], []]
    for path in (page, image):
        assert (await client.get(path)).status_code == 404
    await client.patch(document, json={"excluded_pages": []})
    workbook = {"file": ("coast.xlsx", (tmp_path / "lesson.xlsx").read_bytes())}
    assert events(await client.post(url + "/documents/stream", files=workbook))[-1][0] == "ready"
    await client.patch(url, json={"study_mode": "direct_test"})
    await client.patch(url, json={"study_mode": "learn_then_test"})
    listing = await client.get(url + "/documents")
    assert "Sheet Coast" not in listing.text and digest not in listing.text
    for path in (page, image):
        assert (await client.get(path)).status_code == 409


async def test_stream_consent_is_bound_to_uploaded_passages_and_rolls_back_until_approved(
    database_url,
):
    sent = []

    def provider(request):
        sent.append(json.loads(request.content)["input"])
        return Response(200, json={"data": [{"index": 0, "embedding": [1.0] * 1024}]})

    async with (
        AsyncClient(base_url="https://provider.test/v1/", transport=MockTransport(provider)) as api,
        workbench_client(database_url, embedder=OpenAICompatibleEmbedder(api, "embed")) as client,
    ):
        sample = (await client.get("/api/spaces")).json()[0]["id"]
        url = f"/api/spaces/{sample}/documents"
        files = {"file": ("test.md", b"Ocean")}
        event, preview = events(await client.post(url + "/stream", files=files))[-1]
        assert event == "approval" and preview["passages"] == ["Ocean"]
        assert preview["space_id"] == sample
        approved = {"embedding_consent": json.dumps(preview)}
        changed = {"file": ("test.md", b"Changed")}
        retry = await client.post(url + "/stream", files=changed, data=approved)
        assert events(retry)[-1][0] == "approval"
        assert sent == [] and (await client.get(url)).json() == []
        ready = await client.post(url + "/stream", files=files, data=approved)
        assert events(ready)[-1][0] == "ready"
        assert sent == [["Ocean"]]


async def test_material_reading_topic_keeps_its_slide_number_when_a_prior_slide_is_excluded(
    client, tmp_path
):
    generate(tmp_path)
    space = (
        await client.post("/api/spaces", json={"subject": "Science", "chapter": "Ocean"})
    ).json()
    url = "/api/spaces/" + space["id"]
    files = {"file": ("deck.pptx", (tmp_path / "lesson.pptx").read_bytes())}
    event, doc = events(await client.post(url + "/documents/stream", files=files))[-1]
    assert event == "ready"
    draft = {"chapter": "Ocean", "topics": ["Moon"], "excluded_pages": [1]}
    assert (await client.patch(url + "/documents/" + doc["id"], json=draft)).status_code == 204
    (card,) = (await client.get(url)).json()["cards"]
    assert card["topic"].endswith("Slide 2")
    assert card["citation"]["label"] == "Slide 2" and card["citation"]["figure_hashes"] == []

async def test_pdf_crop_is_clipped_to_the_illustration_and_revoked_with_the_page(client, tmp_path):
    generate(tmp_path)
    sample = (await client.get("/api/spaces")).json()[0]["id"]
    url = f"/api/spaces/{sample}/documents"
    files = {"file": ("lesson.pdf", (tmp_path / "lesson.pdf").read_bytes())}
    _, doc = events(await client.post(url + "/stream", files=files))[-1]
    path = f"{url}/{doc['id']}"
    crop = f"{path}/pages/1/crop/{doc['figure_hashes'][0][0]}"
    data = (await client.get(crop)).json()
    assert data["box"] == pytest.approx([40 / 595, 60 / 842, 168 / 595, 140 / 842])
    png = base64.b64decode(data["src"].split(",")[1])
    width = int.from_bytes(png[16:20])
    height = int.from_bytes(png[20:24])
    assert width >= 512 and width / height == pytest.approx(1.6, abs=0.01)
    await client.patch(path, json={"excluded_pages": [1]})
    assert (await client.get(crop)).status_code == 404
