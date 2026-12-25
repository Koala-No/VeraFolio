"""§8.1 acceptance through HTTP and SSE, using the supplied 408 sample."""

import os

import pymupdf
import pytest
from conftest import events, workbench_client

from verafolio.sandbox import LocalDeterministicSandboxAdapter
from fake_llm import DeterministicFakeLLM


@pytest.fixture
async def client(database_url):
    async with workbench_client(database_url, llm=DeterministicFakeLLM()) as http:
        yield http


@pytest.fixture
async def chapter(client):
    spaces = (await client.get("/api/spaces")).json()
    sample = next(s for s in spaces if s["subject"] == "408" and s["chapter"] == "栈与队列")
    return "/api/spaces/" + sample["id"]


async def test_t01_only_the_allowed_page_reaches_search_consent_and_the_stream(client, chapter):
    await client.patch(chapter, json={"position": 2})
    name = "自编栈与队列样例"
    passage = "回绕时，rear 指向下一写入位。"
    text = "栈与队列\n回绕排除页\n\n" + passage
    doc = (await client.post(chapter + "/documents", json={"name": name, "text": text})).json()
    assert doc["page_count"] == 2
    path = chapter + "/documents/" + doc["id"]
    scope = {"chapter": "栈与队列", "topics": ["指针回绕"], "excluded_pages": [1]}
    assert (await client.patch(path, json=scope)).status_code == 204
    space = await client.post("/api/spaces", json={"subject": "数学", "chapter": "栈与队列"})
    other = "/api/spaces/" + space.json()["id"]
    foreign = {"name": name, "text": "栈与队列\n回绕跨空间私密页"}
    assert (await client.post(other + "/documents", json=foreign)).status_code == 201
    query = {"query": "回绕"}
    expected = [
        {
            "document_id": doc["id"],
            "document": name,
            "page": 2,
            "label": "Page 2",
            "figure_hashes": [],
            "passage": passage,
            "page_text": passage,
        }
    ]
    assert (await client.post(chapter + "/search", json=query)).json() == expected
    preview = (await client.post(chapter + "/tutor/preview", json=query)).json()
    assert preview["passages"] == expected and preview["granted"] is False
    stream = chapter + "/tutor/stream"
    body = {"token": preview["token"], "confirm": True}
    assert (await client.post(stream, json={**body, "confirm": False})).status_code == 403
    frames = events(await client.post(stream, json=body))
    assert "".join(d["text"] for e, d in frames if e == "delta") == "根据原文，" + passage
    assert frames[-1][0] == "done" and frames[-1][1]["kind"] == "answer"
    assert frames[-1][1]["citations"] == expected
    assert "排除页" not in str(frames) and "跨空间私密页" not in str(frames)
    assert (await client.get(other)).json()["outbound_consent"] is False
    assert (await client.get(chapter)).json()["position"] == 2
    with pymupdf.open() as pdf:
        page = pdf.new_page()
        page.draw_rect((10, 10, 110, 30), fill=(0, 0, 0))
        scan = await client.post(
            chapter + "/documents/pdf", files={"file": ("样例扫描页.pdf", pdf.tobytes())}
        )
    assert scan.status_code == 201 and scan.json()["scan_pages"] == [1]
    page_url = chapter + "/documents/" + scan.json()["id"] + "/pages/1"
    assert (await client.put(page_url, json={"text": "手工补录栈顶"})).status_code == 204
    result = await client.post(chapter + "/search", json={"query": "栈顶"})
    assert [hit["passage"] for hit in result.json()] == ["手工补录栈顶"]


async def test_t02_all_five_questions_stay_sealed_until_confirmation(client, chapter):
    source = {"name": "讲解样例", "text": "栈与队列\n回绕演算：沿着 6、7、0 计数。"}
    assert (await client.post(chapter + "/documents", json=source)).status_code == 201
    question = {"query": "回绕"}
    before = (await client.post(chapter + "/tutor/preview", json=question)).json()
    stale = {"token": before["token"], "confirm": True}
    await client.patch(chapter, json={"position": 3})
    quiz = (await client.patch(chapter, json={"confirm_walkthrough": True})).json()
    ids = ["stack-order", "queue-empty", "queue-full", "shared-stack", "queue-length"]
    assert [q["id"] for q in quiz["questions"]] == ids
    assert all(set(q) == {"id", "prompt", "options"} for q in quiz["questions"])
    assert quiz["cards"] == [] and quiz["assistance"] == {}
    assert quiz["result"] is quiz["practice"] is quiz["diagram"] is quiz["conflict"] is None
    draft = {**quiz["draft"], "sheet": "A,,?,跳,D"}
    saved = (await client.put(chapter + "/draft", json=draft)).json()
    assert saved["sheet"] == "A,,?,跳,D"
    incomplete = await client.post(
        chapter + "/submissions", json={**saved, "confirm_submission": True}
    )
    assert incomplete.status_code == 422 and "留空" in incomplete.text
    doubts = {}
    for question_id in ids:
        ask = {
            "batch_token": saved["batch_token"],
            "question_id": question_id,
            "doubt": "答案和提示？",
        }
        doubts[question_id] = ["答案和提示？"]
        assert (await client.patch(chapter, json=ask)).json() == {
            **quiz,
            "draft": saved,
            "doubts": doubts,
        }
    reading = (await client.patch(chapter, json={"study_mode": "learn_then_test"})).json()
    assert reading["quiz_pending"] and reading["diagram"] is None
    assert all("citation" not in card and not card["formula"] for card in reading["cards"])
    for response in [
        await client.post(chapter + "/search", json=question),
        await client.post(chapter + "/tutor/preview", json=question),
        await client.post(chapter + "/tutor/stream", json=stale),
    ]:
        assert response.status_code == 409 and "6、7、0" not in response.text
    assert (await client.get(chapter + "/steps/3")).status_code == 404
    single = (await client.patch(chapter, json={"study_mode": "practice_one_by_one"})).json()
    open_card = {"round_token": single["practice"]["round_token"], "practice": "循环队列判满"}
    card = (await client.patch(chapter, json=open_card)).json()["practice"]
    reveal = {"practice_token": card["batch_token"], "reveal": True}
    other = (await client.patch(chapter, json=reveal)).json()
    assert other["practice"]["id"] == "queue-full-rear"
    assert other["practice"]["feedback"]["citation"] is None
    assert "交卷" in other["practice"]["feedback"]["explanation"]
    assert "(rear + 1) mod N = front" not in str(other)
    restored = (await client.patch(chapter, json={"study_mode": "direct_test"})).json()
    assert restored["draft"] == saved and restored["doubts"] == doubts
    complete = {**saved, "sheet": "A,B?,?,跳,D", "confirm_submission": True}
    result = (await client.post(chapter + "/submissions", json=complete)).json()
    assert result["doubts"] == doubts
    assert [a["choice"] for a in result["attempts"]] == ["A", "B", None, None, "D"]
    assert [a["answer"] for a in result["feedback"]] == ["A", "B", "D", "C", "B"]


@pytest.fixture
async def graded(client, chapter):
    quiz = (await client.patch(chapter, json={"study_mode": "direct_test"})).json()
    batch = {**quiz["draft"], "sheet": "A，B?，?，跳，D", "confirm_submission": True}
    result = await client.post(chapter + "/submissions", json=batch)
    assert result.status_code == 200
    return batch, result.json()


async def test_t03_repeated_confirmation_produces_one_round_and_three_weak_topics(
    client, chapter, graded
):
    batch, result = graded
    assert (await client.post(chapter + "/submissions", json=batch)).json() == result
    assert (await client.get(chapter)).json()["result"] == result
    assert result["previous"] == result["retests"] == []
    assert {a["batch_token"] for a in result["attempts"]} == {batch["batch_token"]}
    assert [a["correct"] for a in result["attempts"]] == [True, True, None, None, False]
    summary = result["summary"]
    assert summary["counts"] == {"right": 2, "wrong": 1, "unknown": 1, "self_skipped": 1}
    assert summary["queue"] == ["循环队列判满", "循环队列长度", "循环队列判空"]
    assert summary["mastery"] == {
        "栈的先进后出": "verified_once",
        "循环队列判空": "needs_verification",
        "循环队列判满": "needs_remediation",
        "共享栈": "unverified",
        "循环队列长度": "needs_remediation",
    }
    assert "(1 − 6 + 8) mod 8 = 3" in result["feedback"][4]["explanation"]
    assert result["diagram"]["path"] == [6, 7, 0]


async def test_t04_six_new_variants_separate_aided_and_independent_retests(client, chapter, graded):
    batch, original = graded
    variants = [
        ("循环队列长度", "queue-length-rear", "C", "2"),
        ("循环队列长度", "queue-length-front", "A", "10"),
        ("循环队列判满", "queue-full-rear", "B", "7"),
        ("循环队列判满", "queue-full-push", "D", "2"),
        ("循环队列判空", "queue-empty-pop", "C", "3"),
        ("循环队列判空", "queue-empty-wrap", "B", "0"),
    ]
    for topic, question_id, letter, value in variants:
        start = {"round_token": batch["batch_token"], "practice": topic}
        card = (await client.patch(chapter, json=start)).json()["practice"]
        assert card["id"] == question_id and card["verification_status"] == "curated"
        assert card["feedback"] is None and card["hints"] == []
        assert card["options"]["ABCD".index(letter)] == value
        token = {"practice_token": card["batch_token"]}
        if question_id == "queue-length-rear":
            for step in [1, 2]:
                hinted = await client.patch(chapter, json={**token, "hint": step})
                assert (
                    hinted.json()["practice"]["hints"]
                    == [
                        "从队头下标沿出队方向计算下一写入位。",
                        "从下标 8 前进两步至下标 0，尚需前进两步。",
                    ][:step]
                )
        done = (await client.patch(chapter, json={**token, "response": letter})).json()
        assert done["practice"]["attempt"]["correct"] is True
        result = done["result"]
        assert result["attempts"] == original["attempts"]
    assert [r["attempt"]["hints_used"] for r in result["retests"]] == [2, 0, 0, 0, 0, 0]
    summary = result["summary"]
    assert summary["retest"] == {
        "total": 3,
        "paired": 3,
        "passed": 2,
        "assisted": 1,
        "missing": 0,
        "failed": 0,
        "abandoned": 0,
        "not_started": 0,
    }
    assert summary["mastery"]["循环队列长度"] == "verified_once"
    assert (
        summary["mastery"]["循环队列判空"]
        == summary["mastery"]["循环队列判满"]
        == "provisionally_mastered"
    )
    assert [a["question_id"] for a in summary["evidence"]["循环队列长度"]] == ["queue-length-front"]


@pytest.mark.parametrize(
    "script, status, correct, mastery",
    [
        ("print((3 - 9 + 11) % 11)", "rule_verified", True, "verified_once"),
        ("print((3 - 9 + 10) % 10)", "unverified", None, "needs_remediation"),
    ],
)
async def test_only_a_matching_sandbox_result_can_add_evidence(
    chapter, graded, database_url, script, status, correct, mastery
):
    batch, _ = graded
    topic = "循环队列长度"
    candidate = {
        "space_id": chapter.rsplit("/", 1)[1],
        "parent_id": "queue-length",
        "topic": topic,
        "prompt": "循环队列长 11，front = 9，rear = 3 指向下一写入位，队长是多少？",
        "options": ["3", "4", "5", "6"],
        "answer": "C",
        "explanation": "9、10、0、1、2 共五项。",
        "hints": ["从队头开始数。", "末尾有两项。"],
        "script": script,
    }
    sandbox = (
        None if os.getenv("VERAFOLIO_TEST_DOCKER") == "1" else LocalDeterministicSandboxAdapter()
    )
    async with workbench_client(database_url, candidates=[candidate], sandbox=sandbox) as http:
        start = {"practice": topic, "round_token": batch["batch_token"]}
        for _ in range(3):
            curated = (await http.patch(chapter, json=start)).json()["practice"]
            assert curated["verification_status"] == "curated"
            skip = {"practice_token": curated["batch_token"], "response": "?"}
            assert (await http.patch(chapter, json=skip)).status_code == 200
        card = (await http.patch(chapter, json=start)).json()["practice"]
        assert card["provenance"] == "ai_generated" and card["verification_status"] == status
        response = {"practice_token": card["batch_token"], "response": "C"}
        done = (await http.patch(chapter, json=response)).json()
        assert done["practice"]["attempt"]["correct"] is correct
        summary = done["result"]["summary"]
        assert summary["mastery"][topic] == mastery
        assert (topic in summary["evidence"]) is (correct is True)


async def test_t05_suspend_exactly_the_three_rear_topics_then_replay_and_dispute(client, chapter):
    for name, text in [
        ("样例甲", "栈与队列\n队长计算结果为 3，rear 指向下一写入位。"),
        ("样例乙", "栈与队列\nrear 指向队尾元素。队长计算结果为 4。"),
    ]:
        source = await client.post(chapter + "/documents", json={"name": name, "text": text})
        assert source.status_code == 201
    quiz = (await client.patch(chapter, json={"study_mode": "direct_test"})).json()
    assert quiz["conflict"] is None
    paused = (await client.patch(chapter, json={"study_mode": "learn_then_test"})).json()
    assert paused["conflict"]["active"] is None and "队长计算结果" not in str(paused)
    assert paused["conflict"]["next_slot"]["passage"] == "rear 指向下一写入位。"
    assert paused["conflict"]["tail"]["passage"] == "rear 指向队尾元素。"
    await client.patch(chapter, json={"study_mode": "direct_test"})
    batch = {**quiz["draft"], "sheet": "A,D,B,B,C", "confirm_submission": True}
    raw = (await client.post(chapter + "/submissions", json=batch)).json()
    assert [a["correct"] for a in raw["attempts"]] == [True, None, None, False, None]
    assert [i for i, f in enumerate(raw["feedback"], 1) if f is None] == [2, 3, 5]
    assert raw["summary"]["mastery"] == {
        "栈的先进后出": "verified_once",
        "循环队列判空": "conflict_suspended",
        "循环队列判满": "conflict_suspended",
        "共享栈": "needs_remediation",
        "循环队列长度": "conflict_suspended",
    }
    resolved = (await client.patch(chapter, json={"active_convention": "tail"})).json()["result"]
    assert resolved["attempts"] == raw["attempts"]
    assert [f["answer"] for f in resolved["feedback"]] == ["A", "D", "B", "C", "C"]
    assert resolved["summary"]["counts"] == {"right": 4, "wrong": 1}
    for i in (0, 3):
        assert resolved["feedback"][i] == raw["feedback"][i]
    item = {"batch_token": batch["batch_token"], "question_id": "queue-length"}
    held = (await client.patch(chapter, json={**item, "disputed": True})).json()["result"]
    assert held["summary"]["counts"] == {"right": 3, "wrong": 1}
    assert held["attempts"] == raw["attempts"]
    restored = await client.patch(chapter, json={**item, "disputed": False})
    assert restored.json()["result"] == resolved


async def test_t06_refresh_and_ten_minute_sprint_retain_the_unsubmitted_three_answers(
    client, chapter
):
    quiz = (await client.patch(chapter, json={"study_mode": "direct_test"})).json()
    draft = {**quiz["draft"], "sheet": "A,B?,C"}
    assert (await client.put(chapter + "/draft", json=draft)).status_code == 200
    refreshed = (await client.get(chapter)).json()
    assert refreshed["draft"] == {**draft, "revision": 1}
    assert refreshed["result"] is None
    plan = (await client.post(chapter + "/sprint", json={"minutes": 10})).json()
    assert [item["topic"] for item in plan["covered"]] == ["循环队列长度", "循环队列判满"]
    command = {"start_sprint": {"minutes": 10}, "confirmed_plan": plan}
    sprint = (await client.patch(chapter, json=command)).json()
    assert sprint["sprint"] == plan and sprint["result"] is None
    assert sprint["draft"] == refreshed["draft"] and sprint["quiz_pending"]
    assert (await client.get(chapter)).json()["questions"] == quiz["questions"]
    restored = (await client.patch(chapter, json={"end_sprint": True})).json()
    assert restored == refreshed


async def test_t07_outage_keeps_selection_grades_and_history_and_retry_never_regrades(
    chapter, graded, database_url
):
    batch, original = graded
    async with workbench_client(database_url, llm=DeterministicFakeLLM(fail_once=True)) as http:
        doc = {"name": "回绕样例", "text": "栈与队列\n下标回绕发生在数组末端。"}
        assert (await http.post(chapter + "/documents", json=doc)).status_code == 201
        start = {"round_token": batch["batch_token"], "practice": "循环队列长度"}
        card = (await http.patch(chapter, json=start)).json()["practice"]
        select = {"practice_token": card["batch_token"], "selection": "C"}
        before = (await http.patch(chapter, json=select)).json()
        assert before["practice"]["sheet"] == "C"
        path = chapter + "/tutor"
        preview = (await http.post(path + "/preview", json={"query": "下标回绕"})).json()
        body = {"token": preview["token"], "confirm": True}
        failure = events(await http.post(path + "/stream", json=body))
        assert not any(event == "delta" for event, _ in failure)
        assert failure[-1][0] == "error"
        interrupted = (await http.get(chapter)).json()
        assert interrupted["practice"] == before["practice"]
        assert interrupted["result"]["attempts"] == original["attempts"]
        answer = {"practice_token": card["batch_token"], "response": "C"}
        graded_locally = (await http.patch(chapter, json=answer)).json()["result"]
        assert len(graded_locally["retests"]) == 1
        assert graded_locally["retests"][0]["attempt"]["correct"] is True
        retry = events(await http.post(path + "/stream", json=body))
        assert retry[-1][0] == "done"
        assert (
            "".join(d["text"] for e, d in retry if e == "delta")
            == "根据原文，下标回绕发生在数组末端。"
        )
        assert (await http.post(chapter + "/submissions", json=batch)).json() == graded_locally
        assert (await http.patch(chapter, json=answer)).json()["result"] == graded_locally


async def test_t07_pending_chapter_draft_grades_offline_while_another_space_retries(
    chapter, database_url
):
    async with workbench_client(database_url, llm=DeterministicFakeLLM(fail_once=True)) as http:
        quiz = (await http.patch(chapter, json={"study_mode": "direct_test"})).json()
        sheet = {**quiz["draft"], "sheet": "A,B?,C"}
        saved = (await http.put(chapter + "/draft", json=sheet)).json()
        space = await http.post("/api/spaces", json={"subject": "数学", "chapter": "函数"})
        other = "/api/spaces/" + space.json()["id"]
        note = {"name": "样例", "text": "函数\n常数函数的导数为零。"}
        assert (await http.post(other + "/documents", json=note)).status_code == 201
        preview = await http.post(other + "/tutor/preview", json={"query": "导数"})
        body = {"token": preview.json()["token"], "confirm": True}
        stream = other + "/tutor/stream"
        assert events(await http.post(stream, json=body))[-1][0] == "error"
        assert (await http.get(chapter)).json() == {**quiz, "draft": saved}
        batch = {**saved, "sheet": "A,B?,C,跳,D", "confirm_submission": True}
        result = (await http.post(chapter + "/submissions", json=batch)).json()
        assert result["summary"]["counts"] == {"right": 2, "wrong": 2, "self_skipped": 1}
        assert events(await http.post(stream, json=body))[-1][0] == "done"
        assert (await http.post(chapter + "/submissions", json=batch)).json() == result
        assert (await http.get(chapter)).json()["result"] == result


async def test_t08_deleting_the_graded_space_purges_only_its_own_copy_and_history(
    client, chapter, graded
):
    batch, _ = graded
    space = await client.post("/api/spaces", json={"subject": "算法", "chapter": "栈与队列"})
    other = "/api/spaces/" + space.json()["id"]
    name = "同名自编讲义"
    for url, marker in [(chapter, "删除空间"), (other, "保留空间")]:
        source = {"name": name, "text": f"栈与队列\n{marker}的循环队列资料"}
        assert (await client.post(url + "/documents", json=source)).status_code == 201
        hits = (await client.post(url + "/search", json={"query": "循环队列"})).json()
        assert [h["passage"] for h in hits] == [f"{marker}的循环队列资料"]
    saved = (await client.get(other)).json()
    preview = (await client.post(chapter + "/tutor/preview", json={"query": "循环队列"})).json()
    assert (await client.delete(chapter)).status_code == 204
    assert (await client.get(chapter)).status_code == 404
    assert (await client.get(chapter + "/documents")).status_code == 404
    assert (await client.post(chapter + "/search", json={"query": "循环队列"})).status_code == 404
    assert (await client.post(chapter + "/submissions", json=batch)).status_code == 404
    old = {"token": preview["token"], "confirm": True}
    assert (await client.post(chapter + "/tutor/stream", json=old)).status_code == 409
    assert (await client.get(other)).json() == saved
    remaining = await client.post(other + "/search", json={"query": "循环队列"})
    assert [h["passage"] for h in remaining.json()] == ["保留空间的循环队列资料"]
