import asyncio
import json

import pytest
from conftest import events, workbench_client
from httpx import ASGITransport, AsyncClient

from course import QUESTIONS, VARIANTS
from course import create_app
from verafolio.sandbox import LocalDeterministicSandboxAdapter


async def test_first_visit_opens_the_curated_stack_and_queue_space(client):
    spaces = (await client.get("/api/spaces")).json()
    assert spaces[0]["subject"] == "408"
    response = await client.get(f"/api/spaces/{spaces[0]['id']}")
    assert response.status_code == 200
    space = response.json()
    assert space["chapter"] == "栈与队列"
    assert space["coverage"] == {
        "数据结构": ["栈与队列"],
        "计算机组成原理": [],
        "操作系统": [],
        "计算机网络": [],
    }
    assert space["study_mode"] == "learn_then_test"
    assert space["position"] == 0
    assert space["cards"][0]["title"] == "栈与队列的输出顺序"
    assert "栈顶插入和删除" in space["cards"][0]["body"]
    assert space["questions"] == []


async def test_a_new_space_starts_with_only_its_own_scope(client):
    response = await client.post("/api/spaces", json={"subject": " 数学一 ", "chapter": "极限"})
    assert response.status_code == 201
    created = response.json()
    assert created["subject"] == "数学一"
    assert created["coverage"] == {"数学一": ["极限"]}
    assert created["position"] == 0
    assert created["cards"] == created["questions"] == []
    assert (await client.get(f"/api/spaces/{created['id']}")).json() == created
    listed = (await client.get("/api/spaces")).json()
    assert [item["subject"] for item in listed] == ["408", "数学一"]


@pytest.mark.parametrize(
    "invalid", [{"subject": " "}, {"chapter": "\0"}, {"id": "408"}, {"chapter": "甲" * 81}]
)
async def test_invalid_space_never_changes_the_catalog(client, invalid):
    scope = {"subject": "数学一", "chapter": "极限", **invalid}
    assert (await client.post("/api/spaces", json=scope)).status_code == 422
    assert len((await client.get("/api/spaces")).json()) == 1


async def test_unknown_space_cannot_fall_back_to_408(client):
    missing = "/api/spaces/88888888-8888-4888-8888-888888888888"
    assert (await client.get(missing)).status_code == 404
    removed = await client.request("DELETE", missing + "/history", json={"confirm": True})
    assert removed.status_code == 404


async def test_reading_position_follows_a_space_across_switches_and_restarts(client, database_url):
    sample = (await client.get("/api/spaces")).json()[0]["id"]
    url = f"/api/spaces/{sample}"
    moved = await client.patch(url, json={"position": 1})
    assert moved.status_code == 200
    assert moved.json()["cards"][1]["title"] == "循环队列的入队与指针回绕"
    assert moved.json()["questions"] == []
    other = (await client.post("/api/spaces", json={"subject": "数学一", "chapter": "极限"})).json()
    assert (await client.get(f"/api/spaces/{other['id']}")).json()["position"] == 0
    restarted = create_app(database_url)
    async with (
        restarted.router.lifespan_context(restarted),
        AsyncClient(transport=ASGITransport(app=restarted), base_url="http://test") as http,
    ):
        assert (await http.get(url)).json()["position"] == 1
        assert len((await http.get("/api/spaces")).json()) == 2


async def test_only_accept_reading_positions_in_the_active_chapter(client):
    sample = (await client.get("/api/spaces")).json()[0]["id"]
    for value in (-1, 4, False, "1"):
        assert (
            await client.patch(f"/api/spaces/{sample}", json={"position": value})
        ).status_code == 422
    other = (await client.post("/api/spaces", json={"subject": "数学一", "chapter": "极限"})).json()
    url = f"/api/spaces/{other['id']}"
    assert (await client.patch(url, json={"position": 1})).status_code == 422
    assert (await client.get(url)).json() == other


async def test_direct_test_opens_only_question_prompts_and_preserves_reading_position(client):
    sample = (await client.get("/api/spaces")).json()[0]["id"]
    url = f"/api/spaces/{sample}"
    await client.patch(url, json={"position": 2})
    quiz = await client.patch(url, json={"study_mode": "direct_test"})
    assert quiz.status_code == 200
    assert quiz.json()["study_mode"] == "direct_test"
    assert quiz.json()["cards"] == []
    assert len(quiz.json()["questions"]) == 5
    for question in quiz.json()["questions"]:
        assert set(question) == {"id", "prompt", "options"}
        assert len(question["options"]) == 4
    assert (await client.get(url)).json() == quiz.json()
    restored = (await client.patch(url, json={"study_mode": "learn_then_test"})).json()
    assert restored["position"] == 2
    assert restored["questions"] == []
    assert (await client.patch(url, json={"study_mode": "other"})).status_code == 422


async def test_learn_then_test_waits_for_explicit_confirmation_on_the_final_card(client):
    sample = (await client.get("/api/spaces")).json()[0]["id"]
    url = f"/api/spaces/{sample}"
    confirmation = {"confirm_walkthrough": True}
    assert (await client.patch(url, json=confirmation)).status_code == 409
    for position in [1, 2, 3]:
        reading = await client.patch(url, json={"position": position})
        assert reading.json()["questions"] == []
    assert "保留当前 rear 所指的空位" in events(await client.get(url + "/steps/3"))[0][1]
    assert (await client.patch(url, json={"confirm_walkthrough": 1})).status_code == 422
    quiz = (await client.patch(url, json=confirmation)).json()
    assert quiz["study_mode"] == "learn_then_test"
    assert quiz["questions"][0]["id"] == "stack-order"
    assert quiz["cards"] == []
    assert (await client.get(url)).json() == quiz
    assert (await client.patch(url, json={"position": 0})).status_code == 422
    review = (await client.patch(url, json={"study_mode": "learn_then_test"})).json()
    assert review["position"] == 3
    assert review["questions"] == []


async def test_step_explanation_streams_only_the_current_step_and_does_not_move_the_reader(client):
    sample = (await client.get("/api/spaces")).json()[0]["id"]
    url = f"/api/spaces/{sample}"
    reading = (await client.patch(url, json={"position": 1})).json()
    step = await client.get(f"{url}/steps/1")
    assert step.status_code == 200
    assert step.headers["content-type"].startswith("text/event-stream")
    assert "event: step" in step.text
    assert "(7 + 1) mod 8 = 0" in step.text
    assert all("出栈顺序" not in text for _, text in events(step))
    assert (await client.get(url)).json() == reading
    assert (await client.get(f"{url}/steps/0")).status_code == 404
    await client.patch(url, json={"study_mode": "direct_test"})
    assert (await client.get(f"{url}/steps/1")).status_code == 404


async def test_walkthrough_cards_cite_specific_passages_in_the_curated_reader(client):
    sample = (await client.get("/api/spaces")).json()[0]["id"]
    reading = (await client.get(f"/api/spaces/{sample}")).json()
    cards = reading["cards"]
    assert [card["citation"]["page"] for card in cards] == [1, 2, 2, 3]
    assert "rear 指向下一写入位" in cards[1]["body"]
    assert "不计入队长" in cards[2]["body"]
    assert "数组末段（下标 6、7）" in cards[2]["body"]
    assert "有效容量为 7" in cards[3]["body"]
    assert reading["diagram"]["captions"][1] == "写入位"
    assert cards[2]["formula"] == "(rear − front + N) mod N"
    assert "下一个写入位置" in cards[1]["citation"]["passage"]
    for card in cards:
        assert card["body"]
        assert card["citation"]["document"] == "VeraFolio 数据结构讲义"
        assert card["citation"]["passage"] in card["citation"]["page_text"]


async def test_http_contract_describes_the_same_workbench_for_create_read_and_study(client):
    document = (await client.get("/openapi.json")).json()
    routes = document["paths"]
    responses = [
        routes["/api/spaces"]["post"]["responses"]["201"],
        routes["/api/spaces/{space_id}"]["get"]["responses"]["200"],
        routes["/api/spaces/{space_id}"]["patch"]["responses"]["200"],
    ]
    for response in responses:
        schema = response["content"]["application/json"]["schema"]
        assert schema == {"$ref": "#/components/schemas/Workbench"}
    fields = document["components"]["schemas"]["Workbench"]["properties"]
    assert fields["study_mode"]["enum"] == ["learn_then_test", "direct_test", "practice_one_by_one"]
    assert {"position", "cards", "questions", "coverage"} <= fields.keys()


async def open_quiz(client):
    sample = (await client.get("/api/spaces")).json()[0]["id"]
    url = f"/api/spaces/{sample}"
    response = await client.patch(url, json={"study_mode": "direct_test"})
    return url, response.json()


async def test_hub_overview_and_reviews_follow_the_same_schedule_across_sessions(client, database_url, monkeypatch):
    root, quiz = await open_quiz(client)
    path = root + "/planning"
    assert (await client.get(path)).status_code == 409
    token = quiz["draft"]["batch_token"]
    aid = {"batch_token": token, "question_id": "queue-full", "confirm_aid": True}
    assert (await client.patch(root, json=aid)).is_success
    batch = {**quiz["draft"], "sheet": "B,B?,D,C,B", "confirm_submission": True}
    submitted = (await client.post(root + "/submissions", json=batch)).json()
    plan = await client.get(path)
    assert plan.headers["cache-control"] == "no-store"
    wrong, guessed, assisted = plan.json()["mistakes"]
    assert [item["reason"] for item in (wrong, guessed, assisted)] == ["wrong", "uncertain", "assisted"]
    assert (await client.get("/api/spaces/overview")).json()[0]["due"] == 0
    tomorrow = guessed["due"]
    monkeypatch.setattr("verafolio.planning.time", lambda: tomorrow / 1000)
    assert (await client.get("/api/spaces/overview")).json()[0]["due"] == 3
    dispute = {"batch_token": token, "question_id": "stack-order", "disputed": True}
    assert (await client.patch(root, json=dispute)).is_success
    assert (await client.get("/api/spaces/overview")).json()[0]["due"] == 2
    assert (await client.put(path, json={"id": wrong["id"], "kind": "conquered", "value": True})).status_code == 409
    command = {"id": guessed["id"], "kind": "review", "choice": "B", "rating": "good"}
    assert (await client.put(path, json=command | {"choice": "√"})).status_code == 422
    assert (await client.put(path, json=command)).is_success
    again = (await client.put(path, json=command)).json()["mistakes"][-1]
    assert again["due"] == tomorrow + 3 * 86_400_000
    assert again["history"][-1]["guarded"]
    mark = {"id": assisted["id"], "kind": "conquered", "value": True}
    assert (await client.put(path, json=mark)).is_success
    async with workbench_client(database_url) as fresh:
        assert (await fresh.get("/api/spaces/overview")).json()[0]["due"] == 0
        assert (await fresh.get(path)).json()["mistakes"][-1] == again
        assert (await fresh.get(root)).json()["result"]["attempts"] == submitted["attempts"]
        assert (await fresh.put(path, json=mark | {"value": False})).is_success
        retry = (await fresh.put(path, json=command | {"id": assisted["id"]})).json()["mistakes"][0]
        assert retry["due"] == tomorrow + 600_000 and retry["history"][0]["rating"] == "again"
        assert (await fresh.request("DELETE", root + "/history", json={"confirm": True})).is_success
        assert not (await fresh.get(path)).json()["mistakes"]


async def import_conflict(client, url):
    for name, text in [("讲义", "rear 指向下一空位。"), ("教材", "P0\n\nrear 指向队尾元素。")]:
        response = await client.post(url + "/documents", json={"name": name, "text": text})
        assert response.status_code == 201
    return response.json()["id"]


async def test_rear_convention_does_not_change_unrelated_topics_that_share_a_question_id(
    client, monkeypatch
):
    sample = (await client.get("/api/spaces")).json()[0]["id"]
    url = f"/api/spaces/{sample}"
    await import_conflict(client, url)
    with monkeypatch.context() as pool:
        pool.setitem(QUESTIONS[1], "topic", "等差数列")
        pool.setitem(QUESTIONS[1], "prompt", "首项 1，公差 2，第二项是多少？")
        pool.setitem(QUESTIONS[1], "options", ["1", "3", "5", "7"])
        pool.setitem(QUESTIONS[1], "explanation", "1 + 2 = 3。")
        _, quiz = await open_quiz(client)
    batch = {**quiz["draft"], "sheet": "A,B,D,C,C", "confirm_submission": True}
    held = (await client.post(url + "/submissions", json=batch)).json()
    assert held["summary"]["mastery"]["等差数列"] == "verified_once"
    chosen = (await client.patch(url, json={"active_convention": "tail"})).json()["result"]
    assert chosen["summary"]["mastery"]["等差数列"] == "verified_once"
    assert chosen["feedback"][1] == held["feedback"][1]
    assert chosen["feedback"][1]["explanation"] == "1 + 2 = 3。"


async def test_key_correction_is_scoped_to_the_submitted_topic(client, monkeypatch):
    url, quiz = await open_quiz(client)
    batch = {**quiz["draft"], "sheet": "B,B,D,C,B", "confirm_submission": True}
    await client.post(url + "/submissions", json=batch)
    dispute = {"batch_token": batch["batch_token"], "question_id": "stack-order", "disputed": True}
    await client.patch(url, json=dispute)
    correction = {**dispute, "disputed": False, "corrected_answer": "B"}
    assert (await client.patch(url, json=correction)).status_code == 200
    with monkeypatch.context() as pool:
        pool.setitem(QUESTIONS[0], "topic", "栈的操作模拟")
        repeat = (await client.patch(url, json={"restart_batch": batch["batch_token"]})).json()
    later = {**batch, "batch_token": repeat["draft"]["batch_token"]}
    result = (await client.post(url + "/submissions", json=later)).json()
    assert result["summary"]["mastery"]["栈的操作模拟"] == "needs_remediation"
    assert result["previous"][0]["feedback"]["corrections"] == ["A", "B"]
    assert result["feedback"][0]["corrections"] == []


async def old_quiz(client, monkeypatch):
    # The original 408 set had no valid tail-element option for either condition.
    with monkeypatch.context() as pool:
        pool.setitem(
            QUESTIONS[1], "options", ["rear = 0", "front = rear", "front = 0", "rear = front + 1"]
        )
        pool.setitem(
            QUESTIONS[2],
            "options",
            [
                "front = rear",
                "rear = N − 1",
                "(front + 1) mod N = rear",
                "(rear + 1) mod N = front",
            ],
        )
        return await open_quiz(client)


async def test_upgraded_408_results_do_not_credit_new_answers_to_old_distractors(
    client, monkeypatch
):
    url, old = await old_quiz(client, monkeypatch)
    batch = {**old["draft"], "sheet": "A,D,B,C,C", "confirm_submission": True}
    initial = (await client.post(url + "/submissions", json=batch)).json()
    assert initial["summary"]["counts"] == {"right": 2, "wrong": 3}
    await client.patch(url, json={"study_mode": "learn_then_test"})
    await import_conflict(client, url)
    _, paused = await open_quiz(client)
    assert paused["result"]["summary"]["counts"] == {"right": 2}
    tail = (await client.patch(url, json={"active_convention": "tail"})).json()
    result = tail["result"]
    assert result["summary"]["counts"] == {"right": 3}
    assert result["summary"]["queue"] == []
    assert result["summary"]["mastery"]["循环队列判空"] == "conflict_suspended"
    assert result["summary"]["mastery"]["循环队列判满"] == "conflict_suspended"
    assert result["feedback"][1:3] == [None, None]
    assert result["attempts"] == initial["attempts"]
    assert tail["questions"][1]["options"][3] == "rear = front + 1"
    assert tail["questions"][2]["options"][1] == "rear = N − 1"
    changed = (await client.patch(url, json={"active_convention": "next_slot"})).json()
    assert changed["result"]["summary"] == initial["summary"]


async def test_old_draft_keeps_original_options_and_no_initial_grade_for_missing_keys(
    client, monkeypatch
):
    url, old = await old_quiz(client, monkeypatch)
    draft = {**old["draft"], "sheet": "A,D,B,C,C"}
    saved = (await client.put(url + "/draft", json=draft)).json()
    await client.patch(url, json={"study_mode": "learn_then_test"})
    await import_conflict(client, url)
    await client.patch(url, json={"active_convention": "tail"})
    _, restored = await open_quiz(client)
    assert restored["draft"] == saved
    assert restored["questions"][1]["options"][3] == "rear = front + 1"
    assert restored["questions"][2]["options"][1] == "rear = N − 1"
    batch = {**saved, "confirm_submission": True}
    result = (await client.post(url + "/submissions", json=batch)).json()
    assert [a["correct"] for a in result["attempts"]] == [True, None, None, True, True]
    assert result["summary"]["counts"] == {"right": 3}
    assert (await client.post(url + "/submissions", json=batch)).json() == result


async def test_after_restarting_legacy_history_uses_its_own_prompt_options_and_key(
    client, monkeypatch
):
    url, old = await old_quiz(client, monkeypatch)
    batch = {**old["draft"], "sheet": "A,D,B,C,C", "confirm_submission": True}
    initial = (await client.post(url + "/submissions", json=batch)).json()
    await client.patch(url, json={"study_mode": "learn_then_test"})
    await import_conflict(client, url)
    await client.patch(url, json={"active_convention": "tail"})
    await open_quiz(client)
    restarted = (await client.patch(url, json={"restart_batch": batch["batch_token"]})).json()
    repeat = {**batch, "batch_token": restarted["draft"]["batch_token"], "sheet": "A,跳,跳,C,C"}
    result = (await client.post(url + "/submissions", json=repeat)).json()
    assert result["summary"]["mastery"]["循环队列判空"] == "conflict_suspended"
    assert result["summary"]["mastery"]["循环队列判满"] == "conflict_suspended"
    empty, full = result["previous"][1:3]
    assert empty["attempt"] == initial["attempts"][1]
    assert full["attempt"] == initial["attempts"][2]
    assert empty["feedback"] is None and full["feedback"] is None
    assert empty["options"][3] == "rear = front + 1"
    assert full["options"][1] == "rear = N − 1"
    assert empty["prompt"] == old["questions"][1]["prompt"]
    assert restarted["questions"][1]["options"][3] == "(rear + 1) mod N = front"
    assert restarted["questions"][2]["options"][1] == "(rear + 2) mod N = front"
    restored = (await client.patch(url, json={"active_convention": "next_slot"})).json()["result"]
    assert restored["previous"][1]["feedback"]["correct"] is False
    assert restored["previous"][2]["feedback"]["correct"] is False
    assert restored["summary"]["mastery"]["循环队列判空"] == "needs_remediation"


async def test_corrections_from_an_old_option_set_do_not_relabel_a_new_option(client, monkeypatch):
    url, old = await old_quiz(client, monkeypatch)
    batch = {**old["draft"], "sheet": "A,D,B,C,C", "confirm_submission": True}
    await client.post(url + "/submissions", json=batch)
    dispute = {"batch_token": batch["batch_token"], "question_id": "queue-empty", "disputed": True}
    await client.patch(url, json=dispute)
    corrected = {**dispute, "disputed": False, "corrected_answer": "D"}
    assert (await client.patch(url, json=corrected)).json()["result"]["feedback"][1]["correct"]
    restarted = (await client.patch(url, json={"restart_batch": batch["batch_token"]})).json()
    repeat = {**batch, "batch_token": restarted["draft"]["batch_token"]}
    result = (await client.post(url + "/submissions", json=repeat)).json()
    assert result["previous"][1]["feedback"]["corrections"] == ["B", "D"]
    assert result["feedback"][1]["corrections"] == []
    assert result["feedback"][1]["answer"] == "B"
    assert result["attempts"][1]["correct"] is False


async def test_t05_conflict_withholds_grades_and_sources_until_the_proper_stage(client):
    sample = (await client.get("/api/spaces")).json()[0]["id"]
    url = f"/api/spaces/{sample}"
    await import_conflict(client, url)
    conflict = (await client.get(url)).json()["conflict"]
    assert conflict["tail"]["passage"] == "rear 指向队尾元素。"
    assert conflict["next_slot"]["passage"] == "rear 指向下一空位。"
    assert conflict["active"] is None
    _, quiz = await open_quiz(client)
    assert quiz["conflict"] is None and "P0" not in str(quiz)
    batch = {**quiz["draft"], "sheet": "A,D,B,B,C", "confirm_submission": True}
    result = (await client.post(url + "/submissions", json=batch)).json()
    assert result["conflict"] == conflict
    assert result["summary"]["counts"] == {"right": 1, "wrong": 1}
    assert result["summary"]["queue"] == ["共享栈"]
    assert result["summary"]["mastery"]["循环队列长度"] == "conflict_suspended"
    assert [a["correct"] for a in result["attempts"]] == [True, None, None, False, None]
    assert [i for i, answer in enumerate(result["feedback"]) if answer is None] == [1, 2, 4]
    assert result["diagram"] is None
    assert (await client.get(url)).json()["result"] == result


async def test_t05_switching_convention_regrades_only_queue_items_and_preserves_raw_history(client):
    sample = (await client.get("/api/spaces")).json()[0]["id"]
    url = f"/api/spaces/{sample}"
    await import_conflict(client, url)
    _, quiz = await open_quiz(client)
    choose = {"active_convention": "tail"}
    assert (await client.patch(url, json=choose)).status_code == 409
    batch = {**quiz["draft"], "sheet": "A,D,B,B,C?", "confirm_submission": True}
    raw = (await client.post(url + "/submissions", json=batch)).json()
    tail = (await client.patch(url, json=choose)).json()
    result = tail["result"]
    assert result["conflict"]["active"] == "tail"
    assert result["attempts"] == raw["attempts"]
    assert result["summary"]["counts"] == {"right": 4, "wrong": 1}
    assert result["summary"]["queue"] == ["共享栈", "循环队列长度"]
    assert [f["answer"] for f in result["feedback"]] == ["A", "D", "B", "C", "C"]
    assert [f["correct"] for f in result["feedback"]] == [True, True, True, False, True]
    assert tail["questions"][1]["options"][3] == "(rear + 1) mod N = front"
    assert tail["questions"][2]["options"][1] == "(rear + 2) mod N = front"
    assert "指向队尾元素" in tail["questions"][4]["prompt"]
    assert "6、7、0、1" in result["feedback"][4]["explanation"]
    assert result["feedback"][4]["citation"]["document"] == "教材"
    assert result["diagram"]["path"] == [6, 7, 0, 1]
    assert (await client.post(url + "/submissions", json=batch)).json() == result
    assert (await client.get(url)).json() == tail
    assert (await client.patch(url, json={"active_convention": "other"})).status_code == 422
    changed = (await client.patch(url, json={"active_convention": "next_slot"})).json()["result"]
    assert changed["attempts"] == raw["attempts"]
    assert [f["answer"] for f in changed["feedback"]] == ["A", "B", "D", "C", "B"]
    assert changed["summary"]["counts"] == {"right": 1, "wrong": 4}
    assert changed["summary"]["queue"] == ["循环队列判空", "循环队列判满", "共享栈", "循环队列长度"]
    assert changed["feedback"][3] == result["feedback"][3] == raw["feedback"][3]


async def test_t05_dispute_and_withdrawal_replay_one_attempt_without_losing_the_sheet(
    client, database_url
):
    url, quiz = await open_quiz(client)
    batch = {**quiz["draft"], "sheet": "B,B,D,C,B", "confirm_submission": True}
    original = (await client.post(url + "/submissions", json=batch)).json()
    dispute = {"batch_token": batch["batch_token"], "question_id": "stack-order", "disputed": True}
    held = (await client.patch(url, json=dispute)).json()["result"]
    assert held["attempts"] == original["attempts"]
    assert held["feedback"][0]["disputed"] is True
    assert held["feedback"][0]["correct"] is None
    assert held["summary"]["counts"] == {"right": 4}
    assert held["summary"]["queue"] == []
    assert held["summary"]["retest"]["total"] == 0
    assert (await client.patch(url, json=dispute)).json()["result"] == held
    assert (await client.post(url + "/submissions", json=batch)).json() == held
    app = create_app(database_url)
    async with (
        app.router.lifespan_context(app),
        AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as http,
    ):
        assert (await http.get(url)).json()["result"] == held
        withdrawal = {**dispute, "disputed": False}
        assert (await http.patch(url, json=withdrawal)).json()["result"] == original


async def test_disputed_key_correction_is_a_separate_record_for_the_same_question_and_convention(
    client,
):
    sample = (await client.get("/api/spaces")).json()[0]["id"]
    url = f"/api/spaces/{sample}"
    await import_conflict(client, url)
    await client.patch(url, json={"active_convention": "next_slot"})
    _, quiz = await open_quiz(client)
    batch = {**quiz["draft"], "sheet": "A,B,D,C,D?", "confirm_submission": True}
    original = (await client.post(url + "/submissions", json=batch)).json()
    dispute = {"batch_token": batch["batch_token"], "question_id": "queue-length", "disputed": True}
    resolve = {**dispute, "disputed": False, "corrected_answer": "D"}
    assert (await client.patch(url, json=resolve)).status_code == 409
    assert (await client.patch(url, json=dispute)).status_code == 200
    for rejected in [{"corrected_answer": "E"}, {"corrected_answer": "×"}, {"disputed": True}]:
        assert (await client.patch(url, json={**resolve, **rejected})).status_code == 422
    corrected = (await client.patch(url, json=resolve)).json()["result"]
    assert corrected["attempts"] == original["attempts"]
    assert corrected["attempts"][4]["correct"] is False
    assert corrected["feedback"][4]["correct"] is True
    assert corrected["feedback"][4]["answer"] == "D"
    assert corrected["feedback"][4]["corrections"] == ["B", "D"]
    assert " = 3" not in corrected["feedback"][4]["explanation"]
    assert corrected["summary"]["counts"] == {"right": 5}
    assert corrected["summary"]["mastery"]["循环队列长度"] == "needs_verification"
    assert (await client.patch(url, json=resolve)).json()["result"] == corrected
    tail = (await client.patch(url, json={"active_convention": "tail"})).json()["result"]
    assert tail["feedback"][4]["answer"] == "C"
    assert tail["feedback"][4]["corrections"] == []
    restored = (await client.patch(url, json={"active_convention": "next_slot"})).json()["result"]
    assert restored == corrected
    restarted = (await client.patch(url, json={"restart_batch": batch["batch_token"]})).json()
    repeat = {**batch, "batch_token": restarted["draft"]["batch_token"]}
    result = (await client.post(url + "/submissions", json=repeat)).json()
    assert result["attempts"][4]["correct"] is True
    assert result["summary"]["counts"] == {"right": 5}


async def test_only_graded_attempts_in_this_space_can_be_disputed_even_after_restarting(client):
    url, quiz = await open_quiz(client)
    batch = {
        **quiz["draft"],
        "sheet": "B,?,跳,,C",
        "confirm_submission": True,
        "confirm_blanks": True,
    }
    dispute = {"batch_token": batch["batch_token"], "question_id": "stack-order", "disputed": True}
    assert (await client.patch(url, json=dispute)).status_code == 409
    first = (await client.post(url + "/submissions", json=batch)).json()
    other = (
        await client.post("/api/spaces", json={"subject": "408", "chapter": "栈与队列"})
    ).json()
    assert (await client.patch("/api/spaces/" + other["id"], json=dispute)).status_code == 409
    for question in ("queue-empty", "queue-full", "shared-stack", "unknown"):
        assert (
            await client.patch(url, json={**dispute, "question_id": question})
        ).status_code == 409
    assert (await client.patch(url, json={**dispute, "disputed": 1})).status_code == 422
    assert (await client.get(url)).json()["result"] == first
    repeat = (await client.patch(url, json={"restart_batch": batch["batch_token"]})).json()
    assert repeat["result"] is None
    later = {**batch, "batch_token": repeat["draft"]["batch_token"], "sheet": "跳,B,D,C,B"}
    second = (await client.post(url + "/submissions", json=later)).json()
    assert second["summary"]["mastery"]["栈的先进后出"] == "needs_remediation"
    held = (await client.patch(url, json=dispute)).json()["result"]
    assert held["summary"]["mastery"]["栈的先进后出"] == "conflict_suspended"
    assert held["summary"]["counts"] == second["summary"]["counts"]
    assert held["previous"][0]["attempt"] == first["attempts"][0]
    assert held["previous"][0]["feedback"]["disputed"] is True
    assert held["feedback"][0]["disputed"] is False
    resolved = {**dispute, "disputed": False, "corrected_answer": "B"}
    result = (await client.patch(url, json=resolved)).json()["result"]
    assert result["previous"][0]["feedback"]["correct"] is True
    assert result["summary"]["mastery"]["栈的先进后出"] == "verified_once"


async def test_active_convention_updates_lessons_steps_and_grades_until_a_source_disappears(client):
    sample = (await client.get("/api/spaces")).json()[0]["id"]
    url = f"/api/spaces/{sample}"
    _, quiz = await open_quiz(client)
    batch = {**quiz["draft"], "sheet": "A,B,D,C,B", "confirm_submission": True}
    original = (await client.post(url + "/submissions", json=batch)).json()
    await client.patch(url, json={"study_mode": "learn_then_test"})
    document = await import_conflict(client, url)
    paused = (await client.patch(url, json={"study_mode": "direct_test"})).json()["result"]
    assert paused["summary"]["counts"] == {"right": 2}
    assert paused["attempts"] == original["attempts"]
    await client.patch(url, json={"study_mode": "learn_then_test"})
    await client.patch(url, json={"position": 2})
    lesson = (await client.patch(url, json={"active_convention": "tail"})).json()
    assert "先更新 rear" in lesson["cards"][1]["body"]
    assert "队头与队尾均计入队长" in lesson["cards"][2]["body"]
    assert "下一写入位的后继" in lesson["cards"][3]["body"]
    assert lesson["cards"][2]["formula"] == "(rear − front + 1 + N) mod N"
    assert lesson["cards"][3]["formula"] == "(rear + 2) mod N = front"
    assert all(card["citation"]["document"] == "教材" for card in lesson["cards"][1:])
    assert lesson["diagram"]["path"] == [6, 7, 0, 1]
    assert "计入队尾元素" in lesson["diagram"]["notes"][-1]
    step = await client.get(url + "/steps/2")
    assert "6、7、0、1" in json.loads(step.text.split("data: ", 1)[1])
    tail = (await client.patch(url, json={"study_mode": "direct_test"})).json()["result"]
    assert tail["summary"]["counts"] == {"right": 2, "wrong": 3}
    restart = (await client.patch(url, json={"restart_batch": batch["batch_token"]})).json()
    assert "指向队尾元素" in restart["questions"][4]["prompt"]
    assert "P0" not in str(restart)
    repeat = {**batch, "batch_token": restart["draft"]["batch_token"], "sheet": "A,D,B,C,C"}
    result = (await client.post(url + "/submissions", json=repeat)).json()
    assert all(a["correct"] for a in result["attempts"])
    assert (await client.delete(f"{url}/documents/{document}")).status_code == 204
    restored = (await client.get(url)).json()
    assert restored["result"]["conflict"] is None and "P0" not in str(restored)
    assert restored["result"]["summary"]["counts"] == {"right": 2, "wrong": 3}
    assert restored["result"]["attempts"] == result["attempts"]


async def test_unsubmitted_quiz_only_exposes_ordered_prompts_and_an_empty_draft(client):
    url, quiz = await open_quiz(client)
    assert [q["id"] for q in quiz["questions"]] == [
        "stack-order",
        "queue-empty",
        "queue-full",
        "shared-stack",
        "queue-length",
    ]
    last = quiz["questions"][-1]
    assert "front = 6" in last["prompt"] and "rear = 1" in last["prompt"]
    assert last["options"] == ["2", "3", "4", "5"]
    assert quiz["draft"]["batch_token"]
    assert quiz["draft"]["sheet"] == ""
    assert quiz["result"] is None
    assert (await client.get(url)).json() == quiz
    assert (await client.get(url + "/steps/0")).status_code == 404


async def test_saved_raw_draft_survives_restart_and_mode_switch_without_grading(
    client, database_url
):
    url, quiz = await open_quiz(client)
    edited = {**quiz["draft"], "sheet": "A,,?,跳,D,"}
    saved = await client.put(url + "/draft", json=edited)
    assert saved.status_code == 200
    assert saved.json() == {**edited, "revision": 1}
    reading = (await client.patch(url, json={"study_mode": "learn_then_test"})).json()
    assert reading["draft"] is None and reading["result"] is None
    restarted = create_app(database_url)
    async with (
        restarted.router.lifespan_context(restarted),
        AsyncClient(transport=ASGITransport(app=restarted), base_url="http://test") as http,
    ):
        restored = (await http.patch(url, json={"study_mode": "direct_test"})).json()
    assert restored == {**quiz, "draft": saved.json()}


async def test_late_draft_edits_cannot_erase_more_recent_answers(client):
    url, quiz = await open_quiz(client)
    current = {**quiz["draft"], "sheet": "A,B?"}
    saved = await client.put(url + "/draft", json=current)
    retry = await client.put(url + "/draft", json=current)
    assert retry.json() == saved.json()
    stale = await client.put(url + "/draft", json={**current, "sheet": "A"})
    assert stale.status_code == 409
    assert (await client.get(url)).json()["draft"] == saved.json()


async def test_unconfirmed_invalid_or_excess_answers_are_never_graded(client):
    url, quiz = await open_quiz(client)
    batch = {**quiz["draft"], "sheet": "A,B?,?,跳,D", "confirm_submission": True}
    for changes in [
        {"confirm_submission": False},
        {"confirm_submission": 1},
        {"confirm_blanks": "yes"},
        {"sheet": "A,,?,跳,D"},
        {"sheet": "A,B?,?,跳,D,"},
        {"sheet": "A,?,E,跳,D"},
        {"sheet": "A,B,√,跳,D"},
        {"sheet": "A" * 2049},
        {"answer": "A"},
    ]:
        response = await client.post(url + "/submissions", json={**batch, **changes})
        assert response.status_code == 422
        assert "解析" not in response.text
    assert (await client.get(url)).json() == quiz


async def test_concurrent_confirmation_and_retry_replay_one_batch_of_five_attempts(client):
    url, quiz = await open_quiz(client)
    batch = {**quiz["draft"], "sheet": "A, B?, ?, 跳, D", "confirm_submission": True}
    replies = await asyncio.gather(
        *(client.post(url + "/submissions", json=batch) for _ in range(5))
    )
    assert all(reply.status_code == 200 for reply in replies)
    restored = (await client.get(url)).json()
    assert restored["draft"] is None
    result = restored["result"]
    assert all(reply.json() == result for reply in replies)
    assert (await client.post(url + "/submissions", json=batch)).json() == result
    assert [a["confidence"] for a in result["attempts"]] == [
        "confident",
        "uncertain",
        "unknown",
        "self_skipped",
        "confident",
    ]
    assert [a["correct"] for a in result["attempts"]] == [True, True, None, None, False]
    assert {a["batch_token"] for a in result["attempts"]} == {batch["batch_token"]}
    summary = result["summary"]
    assert summary["counts"] == {"right": 2, "wrong": 1, "unknown": 1, "self_skipped": 1}
    assert summary["mastery"]["共享栈"] == "unverified"
    assert summary["queue"] == ["循环队列判满", "循环队列长度", "循环队列判空"]
    assert summary["retest"]["total"] == summary["retest"]["not_started"] == 3


async def test_cannot_confirm_a_different_space_stale_revision_or_inactive_quiz(client):
    url, quiz = await open_quiz(client)
    other = (await client.post("/api/spaces", json={"subject": "数学一", "chapter": "极限"})).json()
    batch = {**quiz["draft"], "sheet": "A,B?,?,跳,D", "confirm_submission": True}
    assert (
        await client.post(f"/api/spaces/{other['id']}/submissions", json=batch)
    ).status_code == 409
    saved = await client.put(url + "/draft", json={**quiz["draft"], "sheet": "B"})
    assert (await client.post(url + "/submissions", json=batch)).status_code == 409
    await client.patch(url, json={"study_mode": "learn_then_test"})
    current = {**batch, "revision": saved.json()["revision"]}
    assert (await client.post(url + "/submissions", json=current)).status_code == 409
    restored = (await client.patch(url, json={"study_mode": "direct_test"})).json()
    assert restored["result"] is None
    assert restored["draft"] == saved.json()


async def test_confirmed_blanks_stay_unanswered_and_late_writes_cannot_replace_them(client):
    url, quiz = await open_quiz(client)
    batch = {
        **quiz["draft"],
        "sheet": "A,,?,跳,D",
        "confirm_blanks": True,
        "confirm_submission": True,
    }
    result = (await client.post(url + "/submissions", json=batch)).json()
    assert result["attempts"][1]["confidence"] == "unanswered"
    late = await client.put(url + "/draft", json={**quiz["draft"], "sheet": "B"})
    assert late.status_code == 409
    changed = {**batch, "sheet": "A,B?,?,跳,D"}
    assert (await client.post(url + "/submissions", json=changed)).status_code == 409
    assert (await client.get(url)).json()["result"] == result


async def test_answer_key_and_wrap_explanation_arrive_only_after_confirmation(client):
    url, quiz = await open_quiz(client)
    sheet = {**quiz["draft"], "sheet": "A，Ｂ？，？\n跳,D"}
    saved = (await client.put(url + "/draft", json=sheet)).json()
    before = await client.get(url)
    for hidden in ["answer", "explanation", "hint", "队列长度为", "6、7、0"]:
        assert hidden not in before.text
    result = await client.post(url + "/submissions", json={**saved, "confirm_submission": True})
    feedback = result.json()["feedback"]
    assert [item["answer"] for item in feedback] == ["A", "B", "D", "C", "B"]
    assert "有效下标为 6、7、0" in feedback[4]["explanation"]
    assert "队列长度为" in feedback[4]["explanation"]
    assert "(1 − 6 + 8) mod 8 = 3" in feedback[4]["explanation"]
    assert feedback[4]["citation"]["page"] == 2
    for item in feedback:
        assert item["citation"]["passage"] in item["citation"]["page_text"]


async def test_restart_requires_a_completed_batch_and_keeps_old_attempts_for_replay(client):
    url, quiz = await open_quiz(client)
    restart = {"restart_batch": quiz["draft"]["batch_token"]}
    assert (await client.patch(url, json=restart)).status_code == 409
    batch = {**quiz["draft"], "sheet": "A,B?,?,跳,D", "confirm_submission": True}
    assert (await client.post(url + "/submissions", json=batch)).status_code == 200
    next_quiz = (await client.patch(url, json=restart)).json()
    assert next_quiz["draft"]["batch_token"] != restart["restart_batch"]
    assert [q.get("previous_attempts", 0) for q in next_quiz["questions"]] == [1, 1, 0, 0, 1]
    assert next_quiz["draft"]["sheet"] == ""
    assert next_quiz["result"] is None
    assert (await client.patch(url, json=restart)).status_code == 409
    repeated = {**batch, **next_quiz["draft"], "sheet": "A,B,D,C,B"}
    result = (await client.post(url + "/submissions", json=repeated)).json()
    assert result["summary"]["mastery"]["循环队列长度"] == "needs_verification"
    assert result["summary"]["mastery"]["栈的先进后出"] == "verified_once"
    assert len(result["summary"]["queue"]) == result["summary"]["retest"]["total"] == 4


async def test_worked_queue_path_only_available_in_the_lesson_or_confirmed_feedback(client):
    sample = (await client.get("/api/spaces")).json()[0]["id"]
    lesson = (await client.get(f"/api/spaces/{sample}")).json()
    assert lesson["diagram"]["path"] == [6, 7, 0]
    url, quiz = await open_quiz(client)
    assert quiz["diagram"] is None
    batch = {**quiz["draft"], "sheet": "A,B?,?,跳,D", "confirm_submission": True}
    result = (await client.post(url + "/submissions", json=batch)).json()
    assert result["diagram"] == lesson["diagram"]


async def test_deleted_space_rejects_replayed_batches_and_late_draft_saves(client):
    url, quiz = await open_quiz(client)
    saved = (
        await client.put(url + "/draft", json={**quiz["draft"], "sheet": "A,B?,?,跳,D"})
    ).json()
    batch = {**saved, "confirm_submission": True}
    assert (await client.post(url + "/submissions", json=batch)).status_code == 200
    assert (await client.delete(url)).status_code == 204
    assert (await client.get(url)).status_code == 404
    assert (await client.put(url + "/draft", json=saved)).status_code == 404
    assert (await client.post(url + "/submissions", json=batch)).status_code == 404


async def graded_quiz(client, sheet="A,B?,?,跳,D"):
    url, quiz = await open_quiz(client)
    batch = {**quiz["draft"], "sheet": sheet, "confirm_submission": True}
    result = (await client.post(url + "/submissions", json=batch)).json()
    return url, batch["batch_token"], result


async def test_delete_history_requires_confirmation_and_keeps_documents(client):
    url, token, _ = await graded_quiz(client)
    note = {"name": "讲义", "text": "栈与队列\n循环队列"}
    document = (await client.post(url + "/documents", json=note)).json()
    before = (await client.get(url)).json()
    for body in ({}, {"confirm": False}, {"confirm": 1}):
        denied = await client.request("DELETE", url + "/history", json=body)
        assert denied.status_code == 422
    assert (await client.get(url)).json() == before

    removed = await client.request("DELETE", url + "/history", json={"confirm": True})
    assert removed.status_code == 204
    reset = (await client.get(url)).json()
    assert reset["result"] is None and reset["draft"]["sheet"] == ""
    assert reset["draft"]["batch_token"] != token
    assert (await client.patch(url, json={"restart_batch": token})).status_code == 409
    await client.patch(url, json={"study_mode": "learn_then_test"})
    assert (await client.get(url + "/documents")).json() == [document]


async def test_delete_history_preserves_a_hidden_draft_but_removes_finished_practice(client):
    url, token, _ = await graded_quiz(client)
    doubt = {"batch_token": token, "question_id": "stack-order", "disputed": True}
    assert (await client.patch(url, json=doubt)).status_code == 200
    quiz = (await client.patch(url, json={"restart_batch": token})).json()
    edited = {**quiz["draft"], "sheet": "A,B?,?,跳,D"}
    saved = (await client.put(url + "/draft", json=edited)).json()
    mode = {"study_mode": "practice_one_by_one"}
    practice = (await client.patch(url, json=mode)).json()["practice"]
    answer = {"practice_token": practice["batch_token"], "response": "B"}
    assert (await client.patch(url, json=answer)).json()["practice"]["attempt"]
    cleared = await client.request("DELETE", url + "/history", json={"confirm": True})
    assert cleared.status_code == 204
    assert (await client.get(url)).json()["practice"] is None
    restored = (await client.patch(url, json={"study_mode": "direct_test"})).json()
    assert restored["draft"] == saved
    batch = {**saved, "confirm_submission": True}
    result = (await client.post(url + "/submissions", json=batch)).json()
    assert result["previous"] == result["retests"] == []
    assert (await client.patch(url, json=doubt)).status_code == 409


async def test_delete_history_cannot_orphan_an_unfinished_retest(client):
    url, token, _ = await graded_quiz(client)
    start = {"practice": "循环队列长度", "round_token": token}
    practice = (await client.patch(url, json=start)).json()["practice"]
    selection = {"practice_token": practice["batch_token"], "selection": "C"}
    before = (await client.patch(url, json=selection)).json()
    denied = await client.request("DELETE", url + "/history", json={"confirm": True})
    assert denied.status_code == 409 and "练习" in denied.json()["detail"]
    assert (await client.get(url)).json() == before


async def test_delete_history_waits_for_the_sprint_and_keeps_the_selected_card(client):
    url, quiz = await open_quiz(client)
    sprint = (await client.patch(url, json={"start_sprint": {"minutes": 10}})).json()
    token = sprint["practice"]["batch_token"]
    select = {"practice_token": token, "selection": "B"}
    before = (await client.patch(url, json=select)).json()
    denied = await client.request("DELETE", url + "/history", json={"confirm": True})
    assert denied.status_code == 409 and "冲刺" in denied.json()["detail"]
    assert (await client.get(url)).json() == before
    assert (await client.patch(url, json={"end_sprint": True})).json()["draft"] == quiz["draft"]
    deleted = await client.request("DELETE", url + "/history", json={"confirm": True})
    assert deleted.status_code == 204
    resumed = (await client.patch(url, json={"start_sprint": {"minutes": 10}})).json()
    assert resumed["practice"] == before["practice"]


async def test_remediation_opens_a_distinct_verified_question_only_after_submission(client):
    url, quiz = await open_quiz(client)
    topic = "循环队列长度"
    start = {"practice": topic, "round_token": quiz["draft"]["batch_token"]}
    assert (await client.patch(url, json=start)).status_code == 409
    _, _, original = await graded_quiz(client)
    for changes in ({"practice": "共享栈"}, {"practice": "别的考点"}, {"round_token": quiz["id"]}):
        assert (await client.patch(url, json={**start, **changes})).status_code == 409
    opened = (await client.patch(url, json=start)).json()
    card = opened["practice"]
    assert card["topic"] == topic and card["verification_status"] == "curated"
    assert card["id"] != "queue-length" and card["hints"] == []
    assert "front = 8" in card["prompt"] and "4 个元素" in card["prompt"]
    assert card["attempt"] is None and card["feedback"] is None
    assert "answer" not in card and "explanation" not in card
    assert opened["result"] == original
    assert (await client.get(url)).json()["practice"] == card
    assert (await client.patch(url, json=start)).json()["practice"] == card


async def start_practice(client, url, token, topic="循环队列长度"):
    response = await client.patch(url, json={"practice": topic, "round_token": token})
    assert response.status_code == 200
    return response.json()["practice"]


async def test_two_step_hints_are_ordered_idempotent_and_restored_without_a_solution(client):
    url, token, original = await graded_quiz(client)
    card = await start_practice(client, url, token)
    step = {"practice_token": card["batch_token"], "hint": 1}
    assert (await client.patch(url, json={**step, "hint": 2})).status_code == 409
    assert (await client.patch(url, json={**step, "hint": True})).status_code == 422
    first = (await client.patch(url, json=step)).json()
    assert first["practice"]["hints"] == ["从队头下标沿出队方向计算下一写入位。"]
    assert (await client.patch(url, json=step)).json() == first
    two = (await client.patch(url, json={**step, "hint": 2})).json()
    assert two["practice"]["hints"][-1] == "从下标 8 前进两步至下标 0，尚需前进两步。"
    assert two["practice"]["feedback"] is None
    assert two["result"] == original
    await client.patch(url, json={"study_mode": "learn_then_test"})
    assert (await client.patch(url, json=step)).status_code == 409
    restored = (await client.patch(url, json={"study_mode": "direct_test"})).json()
    assert restored == two
    assert (await client.patch(url, json=step)).json() == two


async def test_first_hinted_retest_records_one_aided_attempt_across_races_and_retries(client):
    url, token, original = await graded_quiz(client)
    card = await start_practice(client, url, token)
    attempt = {"practice_token": card["batch_token"]}
    for step in [1, 2]:
        await client.patch(url, json={**attempt, "hint": step})
    for invalid in [{"response": "C", "hints_used": 0}, {"response": "C,D"}, {"response": ""}]:
        assert (await client.patch(url, json={**attempt, **invalid})).status_code == 422
    answer = {**attempt, "response": "C"}
    replies = await asyncio.gather(*(client.patch(url, json=answer) for _ in range(3)))
    after = (await client.get(url)).json()
    assert all(reply.json() == after for reply in replies)
    fact = after["practice"]["attempt"]
    assert fact["correct"] and fact["hints_used"] == 2 and fact["variant"]
    assert fact["round_token"] == token
    assert after["result"]["attempts"] == original["attempts"]
    summary = after["result"]["summary"]
    assert summary["mastery"]["循环队列长度"] == "needs_verification"
    assert summary["retest"]["assisted"] == 1 and summary["retest"]["passed"] == 0
    feedback = after["practice"]["feedback"]
    assert feedback["answer"] == "C" and "(8 + 4) mod 10 = 2" in feedback["explanation"]
    assert feedback["citation"]["page"] == 2
    assert (await client.patch(url, json={**attempt, "hint": 1})).status_code == 409
    assert (await client.patch(url, json={**attempt, "response": "B"})).status_code == 409


async def test_solution_then_two_fresh_passes_promote_but_never_rewrite_the_first_retest(client):
    url, token, _ = await graded_quiz(client)
    first = await start_practice(client, url, token)
    reveal = {"practice_token": first["batch_token"], "reveal": True}
    assert (await client.patch(url, json={**reveal, "reveal": False})).status_code == 422
    viewed = (await client.patch(url, json=reveal)).json()
    assert viewed["practice"]["attempt"]["solution_viewed"]
    assert viewed["practice"]["attempt"]["choice"] is None
    assert viewed["practice"]["feedback"]["answer"] == "C"
    assert (await client.patch(url, json=reveal)).json() == viewed
    assert viewed["result"]["summary"]["retest"]["assisted"] == 1
    topic = "循环队列长度"
    evidence = []
    for answer, mastery in (("A", "verified_once"), ("D", "provisionally_mastered")):
        next_card = await start_practice(client, url, token)
        assert next_card["id"] != first["id"] and next_card["hints"] == []
        assert (await client.patch(url, json=reveal)).status_code == 409
        action = {"practice_token": next_card["batch_token"], "response": answer}
        done = (await client.patch(url, json=action)).json()
        summary = done["result"]["summary"]
        evidence.append(next_card["id"])
        assert summary["mastery"][topic] == mastery
        assert [a["question_id"] for a in summary["evidence"][topic]] == evidence
        assert (summary["retest"]["passed"], summary["retest"]["assisted"]) == (0, 1)
    assert topic not in summary["queue"]
    assert (await client.get(url)).json() == done


async def test_unavailable_variants_remain_pending_and_supply_is_per_round(client):
    url, token, _ = await graded_quiz(client)
    for _ in range(3):
        card = await start_practice(client, url, token)
        response = {"practice_token": card["batch_token"], "response": "?"}
        assert (await client.patch(url, json=response)).status_code == 200
    topic = "循环队列长度"
    next_item = await client.patch(url, json={"practice": topic, "round_token": token})
    assert next_item.status_code == 409 and next_item.json()["detail"] == "待补题"
    exhausted = (await client.get(url)).json()["result"]
    assert exhausted["missing_topics"] == [topic]
    assert exhausted["summary"]["retest"]["failed"] == 1
    assert exhausted["summary"]["retest"]["missing"] == 0
    restarted = await client.patch(url, json={"restart_batch": token})
    assert restarted.json()["practice"] is None
    _, token, result = await graded_quiz(client, "跳,B?,?,跳,D")
    assert (await client.get(url)).json()["practice"] is None
    assert result["summary"]["retest"]["missing"] == 1
    assert result["summary"]["retest"]["not_started"] == 2
    assert result["summary"]["retest"]["total"] == 3


async def exhaust_curated_round(client, topic, sheet):
    url, token, _ = await graded_quiz(client, sheet)
    for _ in range(3):
        card = await start_practice(client, url, token, topic)
        assert card["verification_status"] == "curated"
        action = {"practice_token": card["batch_token"], "response": "?"}
        assert (await client.patch(url, json=action)).status_code == 200
    await client.patch(url, json={"restart_batch": token})
    return await graded_quiz(client, sheet)


async def test_unscripted_ai_variant_is_reference_only_even_after_refresh_and_submission(client):
    topic = "共享栈"
    url, token, before = await exhaust_curated_round(client, topic, "跳,跳,跳,?,跳")
    assert before["summary"]["retest"]["missing"] == 1
    card = await start_practice(client, url, token, topic)
    assert card["verification_status"] == "unverified"
    assert card["provenance"] == "ai_generated" and card["sample"]
    assert "共享栈" in card["prompt"]
    assert card["feedback"] is None and "answer" not in card
    assert (await client.get(url)).json()["practice"] == card
    action = {"practice_token": card["batch_token"], "response": "C"}
    done = (await client.patch(url, json=action)).json()
    assert (await client.patch(url, json=action)).json() == done
    assert done["practice"]["attempt"]["correct"] is None
    assert done["practice"]["feedback"]["answer"] == "C"
    assert done["practice"]["feedback"]["correct"] is None
    assert done["practice"]["feedback"]["citation"]["page"] == 4
    assert done["result"]["summary"] == before["summary"]
    assert done["result"]["missing_topics"] == [topic]
    record = done["result"]["retests"][-1]
    assert record["feedback"] == done["practice"]["feedback"]
    assert record["prompt"] == card["prompt"]
    assert record["provenance"] == "ai_generated" and record["sample"]
    dispute = {"batch_token": card["batch_token"], "question_id": card["id"], "disputed": True}
    assert (await client.patch(url, json=dispute)).status_code == 409
    assert (
        await client.patch(url, json={"practice": topic, "round_token": token})
    ).status_code == 409


async def test_a_pending_candidate_is_resumable_but_never_new_again_next_round(client):
    topic = "共享栈"
    sheet = "跳,跳,跳,?,跳"
    url, token, _ = await exhaust_curated_round(client, topic, sheet)
    state = (await client.get(url)).json()
    assert state["candidate_topics"] == [topic]
    assert not state["recommendations"]
    card = await start_practice(client, url, token, topic)
    await client.patch(url, json={"practice_token": card["batch_token"], "hint": 1})
    paused = (await client.patch(url, json={"pause_practice": card["batch_token"]})).json()
    assert paused["candidate_topics"] == [topic] and not paused["practice"]
    restored = await start_practice(client, url, token, topic)
    assert restored["batch_token"] == card["batch_token"] and len(restored["hints"]) == 1
    await client.patch(url, json={"restart_batch": token})
    _, token, _ = await graded_quiz(client, sheet)
    assert not (await client.get(url)).json()["candidate_topics"]
    assert (
        await client.patch(url, json={"practice": topic, "round_token": token})
    ).status_code == 409


async def test_paused_practice_reference_keeps_its_snapshot_if_generation_stops(
    client, database_url
):
    topic = "共享栈"
    url, token, _ = await exhaust_curated_round(client, topic, "跳,跳,跳,?,跳")
    card = await start_practice(client, url, token, topic)
    await client.patch(url, json={"pause_practice": card["batch_token"]})
    async with workbench_client(database_url, candidates=[]) as http:
        assert (await http.get(url)).json()["candidate_topics"] == [topic]
        assert await start_practice(http, url, token, topic) == card
        reveal = {"practice_token": card["batch_token"], "reveal": True}
        done = (await http.patch(url, json=reveal)).json()
        assert done["practice"]["feedback"]["answer"] == "C" and not done["candidate_topics"]


async def test_a_verified_candidate_is_supplied_once_and_can_earn_first_retest_evidence(client):
    topic = "栈的先进后出"
    url, token, _ = await exhaust_curated_round(client, topic, "?,跳,跳,跳,跳")
    start = {"practice": topic, "round_token": token}
    first, retry = await asyncio.gather(*(client.patch(url, json=start) for _ in range(2)))
    assert first.status_code == retry.status_code == 200
    assert first.json() == retry.json()
    opened = first.json()
    card = opened["practice"]
    assert card["verification_status"] == "rule_verified"
    assert card["provenance"] == "ai_generated" and card["sample"]
    assert "script" not in str(opened) and "answer" not in card and "explanation" not in card
    assert not opened["candidate_topics"] and not opened["result"]["missing_topics"]
    assert opened["result"]["summary"]["retest"]["not_started"] == 1
    assert (await client.get(url)).json() == opened
    answer = {"practice_token": card["batch_token"], "response": "B"}
    done = (await client.patch(url, json=answer)).json()
    assert done["practice"]["feedback"]["correct"]
    assert done["practice"]["feedback"]["citation"]["page"] == 1
    assert "第 3 个出栈元素为 8" in done["practice"]["feedback"]["explanation"]
    assert done["result"]["summary"]["evidence"][topic] == [done["practice"]["attempt"]]
    assert done["result"]["summary"]["retest"]["passed"] == 1
    assert done["result"]["summary"]["mastery"][topic] == "verified_once"
    assert done["result"]["retests"][-1]["prompt"] == card["prompt"]
    assert done["result"]["missing_topics"] == [topic]
    assert (await client.patch(url, json=start)).status_code == 409


async def test_individual_practice_can_finish_a_candidate_without_touching_the_batch(client):
    topic = "共享栈"
    url, quiz = await open_quiz(client)
    state = (await client.patch(url, json={"study_mode": "practice_one_by_one"})).json()
    token = state["practice"]["round_token"]
    for _ in range(3):
        card = await start_practice(client, url, token, topic)
        action = {"practice_token": card["batch_token"], "response": "?"}
        state = (await client.patch(url, json=action)).json()
    assert topic in state["candidate_topics"]
    reference = await start_practice(client, url, token, topic)
    assert reference["verification_status"] == "unverified"
    action = {"practice_token": reference["batch_token"], "response": "A"}
    done = (await client.patch(url, json=action)).json()
    assert done["practice"]["feedback"]["correct"] is None
    assert not done["candidate_topics"] and done["result"] is None
    direct = (await client.patch(url, json={"study_mode": "direct_test"})).json()
    assert direct["draft"] == quiz["draft"]


async def test_ai_variant_needs_its_parent_convention_for_grading_and_replay(client, database_url):
    topic = "循环队列长度"
    url, token, _ = await exhaust_curated_round(client, topic, "跳,跳,跳,跳,?")
    candidate = {
        "space_id": url.split("/")[-1],
        "topic": topic,
        "parent_id": "queue-length",
        "prompt": "数组长 13，front 为 10，rear 为 2 指向下一写入位。队内有几个元素？",
        "options": ["4", "5", "6", "7"],
        "answer": "B",
        "script": "print((2-10+13)%13)",
        "hints": ["看下标回绕。", "从 10 到 0 前进了 3 格。"],
        "explanation": "10、11、12、0、1 共五项。",
    }
    async with workbench_client(
        database_url, candidates=[candidate], sandbox=LocalDeterministicSandboxAdapter()
    ) as http:
        card = await start_practice(http, url, token, topic)
        action = {"practice_token": card["batch_token"], "response": "B"}
        await http.patch(url, json={"study_mode": "learn_then_test"})
        source = await import_conflict(http, url)
        suspended = (await http.patch(url, json={"study_mode": "direct_test"})).json()
        assert (
            suspended["practice"] is None and suspended["result"]["summary"]["retest"]["total"] == 0
        )
        assert (await http.patch(url, json=action)).status_code == 409
        tail = (await http.patch(url, json={"active_convention": "tail"})).json()
        assert tail["practice"] is None and tail["result"]["missing_topics"] == [topic]
        assert not tail["candidate_topics"]
        assert (
            await http.patch(url, json={"practice": topic, "round_token": token})
        ).status_code == 409
        resumed = (await http.patch(url, json={"active_convention": "next_slot"})).json()
        assert resumed["practice"] == card
        done = (await http.patch(url, json=action)).json()
        assert done["result"]["summary"]["retest"]["passed"] == 1
        switched = (await http.patch(url, json={"active_convention": "tail"})).json()
        record = switched["result"]["retests"][-1]
        assert record["feedback"] is None and record["prompt"] == candidate["prompt"]
        assert (
            switched["practice"] is None and topic not in switched["result"]["summary"]["evidence"]
        )
        await http.delete(f"{url}/documents/{source}")
        restored = (await http.get(url)).json()
        assert restored["practice"] == done["practice"]
        assert "P0" not in str(restored)


async def test_only_distinct_server_candidates_with_a_local_parent_are_offered(
    client, database_url
):
    topic = "共享栈"
    url, token, _ = await exhaust_curated_round(client, topic, "跳,跳,跳,?,跳")
    other = (await client.post("/api/spaces", json={"subject": "另一科", "chapter": topic})).json()
    original = (await client.get(url)).json()
    parent = original["questions"][3]
    variant = original["result"]["retests"][-1]
    proposal = {
        "space_id": original["id"],
        "topic": topic,
        "parent_id": parent["id"],
        "prompt": "共享栈数组有 16 格，左右栈分别占 5 格和 4 格，还剩几格？",
        "options": ["6", "7", "8", "9"],
        "answer": "B",
        "hints": ["先合计已用空间。", "左右共用 9 格。"],
        "explanation": "16 − 9 = 7。",
    }
    shuffled = [
        dict(
            proposal,
            prompt="  " + q["prompt"].replace("，", ", ").replace("。", ".") + " ",
            options=q["options"][::-1],
        )
        for q in (parent, variant)
    ]
    proposals = [
        dict(proposal, space_id=other["id"], prompt="另一科的候选"),
        dict(proposal, parent_id="stack-order", prompt="另一考点的候选"),
        *shuffled,
        dict(proposal, options=["6", "7", "7", "9"], prompt="两个相同选项", script="print(6 + 1)"),
        proposal,
        dict(proposal, options=["8", "6", "7", "9"], answer="C"),
    ]
    async with workbench_client(database_url, candidates=proposals) as http:
        action = {"practice": topic, "round_token": token}
        assert (await http.patch(url, json={**action, "script": "print(3 + 4)"})).status_code == 422
        card = await start_practice(http, url, token, topic)
        assert card["prompt"] == proposal["prompt"] and not card["sample"]
        await http.patch(url, json={"practice_token": card["batch_token"], "reveal": True})
        assert (await http.patch(url, json=action)).status_code == 409
        assert (await http.delete(url)).status_code == 204
        assert (await http.patch(url, json=action)).status_code == 404
        other_space = (await http.get("/api/spaces/" + other["id"])).json()
        assert not other_space["candidate_topics"] and not other_space["practice"]


@pytest.mark.parametrize(
    "script, budget",
    [
        ("print(6 + 1)", 1),
        ("print(6 + 2)", 5000),
        ("print(6 // 0)", 5000),
        ("print(7)", 5000),
        ("import socket\nprint(6 + 1)", 5000),
        ("open('file')\nprint(6 + 1)", 5000),
        ("print(6 + 1)\x00", 5000),
        ("print(6 + 1)" + " " * 512, 5000),
    ],
)
async def test_script_failures_never_replace_the_first_verified_retest(
    client, database_url, script, budget
):
    topic = "共享栈"
    url, token, before = await exhaust_curated_round(client, topic, "跳,跳,跳,?,跳")
    candidate = {
        "space_id": url.split("/")[-1],
        "topic": topic,
        "parent_id": "shared-stack",
        "prompt": "共享栈总容量 16，左栈占 5 格，右栈占 4 格，还剩几格？",
        "options": ["6", "7", "8", "9"],
        "answer": "B",
        "hints": ["先算已用空间。", "两栈共占 9 格。"],
        "explanation": "16 − 9 = 7。",
        "script": script,
    }
    options = {"candidates": [candidate], "verification_timeout_ms": budget}
    if budget != 1:
        options["sandbox"] = LocalDeterministicSandboxAdapter()
    async with workbench_client(database_url, **options) as http:
        card = await start_practice(http, url, token, topic)
        assert card["verification_status"] == "unverified"
        assert "script" not in card and "answer" not in card
        action = {"practice_token": card["batch_token"], "response": "B"}
        practice = (await http.patch(url, json=action)).json()
        assert practice["result"]["summary"] == before["summary"]
        assert practice["practice"]["feedback"]["correct"] is None
    fresh = dict(
        candidate,
        prompt="共享栈总容量 15，左栈和右栈各占 4 格，还剩几格？",
        script="print(15 - 2 * 4)",
        explanation="15 − 8 = 7。",
        hints=["先计算两栈的总量。", "已占 8 格。"],
    )
    async with workbench_client(
        database_url, candidates=[fresh], sandbox=LocalDeterministicSandboxAdapter()
    ) as http:
        card = await start_practice(http, url, token, topic)
        assert card["verification_status"] == "rule_verified"
        action = {"practice_token": card["batch_token"], "response": "B"}
        result = (await http.patch(url, json=action)).json()["result"]
        assert result["summary"]["retest"]["passed"] == 1
        assert [e["question_id"] for e in result["summary"]["evidence"][topic]] == [card["id"]]


async def test_switching_topics_cannot_clear_a_hint_or_lose_a_pending_selection(client):
    url, token, _ = await graded_quiz(client)
    first = await start_practice(client, url, token)
    key = {"practice_token": first["batch_token"]}
    await client.patch(url, json={**key, "hint": 1})
    saved = await client.patch(url, json={**key, "selection": "C?"})
    assert saved.status_code == 200
    assert saved.json()["practice"]["attempt"] is None
    await start_practice(client, url, token, "循环队列判空")
    assert (await client.patch(url, json={**key, "response": "C"})).status_code == 409
    restored = await start_practice(client, url, token)
    assert restored["batch_token"] == first["batch_token"]
    assert restored["sheet"] == "C?" and len(restored["hints"]) == 1
    done = (await client.patch(url, json={**key, "response": "C"})).json()
    assert done["result"]["summary"]["retest"]["assisted"] == 1
    assert (await client.patch(url, json={**key, "selection": "A"})).status_code == 409


async def test_a_lucky_guess_then_independent_variant_only_counts_as_aided_first_try(client):
    url, token, _ = await graded_quiz(client)
    topic = "循环队列判满"
    for response, expected in [("B？", "needs_verification"), ("D", "verified_once")]:
        card = await start_practice(client, url, token, topic)
        action = {"practice_token": card["batch_token"], "response": response}
        after = (await client.patch(url, json=action)).json()
        summary = after["result"]["summary"]
        assert summary["mastery"][topic] == expected and after["practice"]["attempt"]["correct"]
        assert summary["retest"]["assisted"] == 1 and summary["retest"]["passed"] == 0
    empty = await start_practice(client, url, token, "循环队列判空")
    action = {"practice_token": empty["batch_token"], "response": "C"}
    after = (await client.patch(url, json=action)).json()
    rate = after["result"]["summary"]["retest"]
    assert (rate["passed"], rate["total"], rate["assisted"], rate["not_started"]) == (1, 3, 1, 1)


async def test_practice_one_by_one_preserves_a_draft_and_never_submits_the_chapter(client):
    url, quiz = await open_quiz(client)
    saved = (await client.put(url + "/draft", json={**quiz["draft"], "sheet": "A,B?,C"})).json()
    mode = {"study_mode": "practice_one_by_one"}
    one = (await client.patch(url, json=mode)).json()
    assert one["study_mode"] == "practice_one_by_one"
    assert one["draft"] is one["result"] is None and one["questions"] == []
    assert one["practice"]["topic"] == "循环队列长度" and one["practice"]["feedback"] is None
    batch = {**saved, "confirm_submission": True, "confirm_blanks": True}
    assert (await client.post(url + "/submissions", json=batch)).status_code == 409
    answer = {"practice_token": one["practice"]["batch_token"], "response": "C"}
    done = (await client.patch(url, json=answer)).json()
    assert done["practice"]["attempt"]["correct"]
    assert done["practice"]["feedback"]["answer"] == "C"
    assert done["result"] is None
    assert (await client.get(url)).json() == done
    restored = (await client.patch(url, json={"study_mode": "direct_test"})).json()
    assert restored == {**quiz, "draft": saved}
    assert (await client.patch(url, json=mode)).json() == done


async def test_seen_unfinished_questions_do_not_reappear_as_unseen_after_changing_rounds(client):
    url, _ = await open_quiz(client)
    single = (await client.patch(url, json={"study_mode": "practice_one_by_one"})).json()
    practice = single["practice"]
    await client.patch(url, json={"practice_token": practice["batch_token"], "hint": 1})
    _, token, _ = await graded_quiz(client)
    second = await start_practice(client, url, token)
    assert second["id"] == "queue-length-front"
    await client.patch(url, json={"restart_batch": token})
    _, next_token, _ = await graded_quiz(client)
    third = await start_practice(client, url, next_token)
    assert third["id"] == "queue-length-after-pop"
    await client.patch(url, json={"restart_batch": next_token})
    _, _, result = await graded_quiz(client)
    assert result["summary"]["retest"]["missing"] == 1


@pytest.mark.parametrize(
    "topic, keys",
    [
        ("循环队列判空", ["B", "D"]),
        ("循环队列判满", ["D", "A"]),
        ("栈的先进后出", ["C", "B"]),
        ("共享栈", ["A", "C"]),
    ],
)
async def test_each_topic_can_recover_from_a_viewed_solution_on_two_verified_new_questions(
    client, topic, keys
):
    url, token, _ = await graded_quiz(client, "?,?,?,?,?")
    card = await start_practice(client, url, token, topic)
    await client.patch(url, json={"practice_token": card["batch_token"], "reveal": True})
    prompts = {card["prompt"]}
    for key in keys:
        next_card = await start_practice(client, url, token, topic)
        assert next_card["prompt"] not in prompts
        prompts.add(next_card["prompt"])
        action = {"practice_token": next_card["batch_token"], "response": key}
        after = (await client.patch(url, json=action)).json()
        assert after["practice"]["attempt"]["correct"]
    assert after["result"]["summary"]["mastery"][topic] == "provisionally_mastered"


async def test_sprint_previews_covered_and_deferred_topics_without_changing_a_draft(client):
    url, quiz = await open_quiz(client)
    draft = (await client.put(url + "/draft", json={**quiz["draft"], "sheet": "A,B?,C,跳"})).json()
    preview = await client.post(url + "/sprint", json={"minutes": 10})
    assert preview.status_code == 200
    plan = preview.json()
    assert [item["topic"] for item in plan["covered"]] == ["循环队列长度", "循环队列判满"]
    assert plan["review_minutes"] == 2
    assert [item["minutes"] for item in plan["covered"]] == [5, 3]
    assert [item["topic"] for item in plan["deferred"]] == [
        "循环队列判空",
        "栈的先进后出",
        "共享栈",
    ]
    assert "跳过" in plan["deferred"][-1]["reason"]
    for hidden in ("answer", "explanation", "hints", "6、7、0"):
        assert hidden not in preview.text
    assert (await client.get(url)).json() == {**quiz, "draft": draft}
    for invalid in ({"minutes": -1}, {"minutes": True}, {"focus": "计组"}, {"important": ["错题"]}):
        assert (await client.post(url + "/sprint", json=invalid)).status_code == 422


async def test_sprint_is_a_resumable_practice_overlay_that_cannot_submit_or_change_the_quiz(client):
    url, quiz = await open_quiz(client)
    draft = (await client.put(url + "/draft", json={**quiz["draft"], "sheet": "A,B?,C"})).json()
    before = (await client.get(url)).json()
    options = {"minutes": 10}
    preview = (await client.post(url + "/sprint", json=options)).json()
    entered = (await client.patch(url, json={"start_sprint": options})).json()
    assert entered["sprint"] == preview
    assert entered["draft"] == draft and entered["result"] is None
    assert entered["study_mode"] == "direct_test" and entered["coverage"] == quiz["coverage"]
    assert entered["practice"]["topic"] == "循环队列长度"
    assert (await client.get(url)).json() == entered
    assert (await client.patch(url, json={"study_mode": "learn_then_test"})).status_code == 409
    batch = {**draft, "confirm_submission": True, "confirm_blanks": True}
    assert (await client.post(url + "/submissions", json=batch)).status_code == 409
    late = {"practice_token": entered["practice"]["batch_token"], "hint": 1}
    assert (await client.patch(url, json=late)).status_code == 200
    assert (await client.patch(url, json={"end_sprint": True})).json() == before
    assert (await client.patch(url, json=late)).status_code == 409
    assert (await client.get(url)).json() == before


async def test_sprint_keeps_prior_remediation_card_and_limits_practice_to_the_confirmed_plan(
    client,
):
    url, token, original = await graded_quiz(client)
    first = await start_practice(client, url, token, "循环队列判空")
    options = {"minutes": 10, "focus": "循环队列长度", "estimates": {"循环队列长度": 8}}
    preview = (await client.post(url + "/sprint", json=options)).json()
    assert [item["topic"] for item in preview["covered"]] == ["循环队列长度"]
    sprint = (await client.patch(url, json={"start_sprint": options})).json()
    outside = {"practice": "循环队列判满", "round_token": token}
    assert (await client.patch(url, json=outside)).status_code == 409
    response = {"practice_token": sprint["practice"]["batch_token"], "response": "C"}
    updated = (await client.patch(url, json=response)).json()
    assert updated["result"]["summary"]["retest"]["passed"] == 1
    assert (
        await client.patch(url, json={"practice": "循环队列长度", "round_token": token})
    ).status_code == 409
    restored = (await client.patch(url, json={"end_sprint": True})).json()
    assert restored["practice"] == first and restored["result"]["attempts"] == original["attempts"]
    assert restored["result"]["summary"]["retest"]["passed"] == 1


async def test_expandable_evidence_uses_submitted_prompts_and_a_paused_card_can_resume(client):
    url, token, original = await graded_quiz(client)
    card = await start_practice(client, url, token)
    pause = {"pause_practice": card["batch_token"]}
    paused = (await client.patch(url, json=pause)).json()
    assert paused["practice"] is None and paused["result"] == original
    assert await start_practice(client, url, token) == card
    attempt = {"practice_token": card["batch_token"], "response": "C"}
    first = (await client.patch(url, json=attempt)).json()
    next_card = await start_practice(client, url, token)
    attempt = {"practice_token": next_card["batch_token"], "response": "A"}
    final = (await client.patch(url, json=attempt)).json()["result"]
    assert final["retests"][0]["attempt"] == first["practice"]["attempt"]
    assert [test["prompt"] for test in final["retests"]] == [card["prompt"], next_card["prompt"]]
    assert [test["feedback"]["answer"] for test in final["retests"]] == ["C", "A"]
    assert "queue-length-after-pop" not in str(final)


async def test_single_practice_recommendations_include_reasons_minutes_and_round_skips(client):
    url, _ = await open_quiz(client)
    one = (await client.patch(url, json={"study_mode": "practice_one_by_one"})).json()
    assert [item["topic"] for item in one["recommendations"]][:2] == [
        "循环队列长度",
        "循环队列判满",
    ]
    assert one["recommendations"][0]["minutes"] == 5
    answer = {"practice_token": one["practice"]["batch_token"], "response": "跳"}
    done = (await client.patch(url, json=answer)).json()
    assert done["practice"]["attempt"]["confidence"] == "self_skipped"
    assert "循环队列长度" not in [item["topic"] for item in done["recommendations"]]
    skipped = {"practice": "循环队列长度", "round_token": one["id"]}
    assert (await client.patch(url, json=skipped)).status_code == 409
    nxt = await start_practice(client, url, one["id"], "共享栈")
    wrong = {"practice_token": nxt["batch_token"], "response": "A"}
    plan = (await client.patch(url, json=wrong)).json()["recommendations"]
    assert plan[0]["topic"] == "共享栈" and "答错" in plan[0]["reason"]


async def test_one_card_sprint_is_scoped_to_available_materials_and_restores_reading_position(
    client,
):
    sample = (await client.get("/api/spaces")).json()[0]["id"]
    url = f"/api/spaces/{sample}"
    reading = (await client.patch(url, json={"position": 2})).json()
    options = {"brief": True, "important": ["共享栈"], "estimates": {"共享栈": 6}}
    plan = (await client.post(url + "/sprint", json=options)).json()
    assert plan["brief"] and plan["minutes"] is None
    assert plan["covered"] == [{"topic": "共享栈", "minutes": 6, "reason": "重要 · 尚未验证"}]
    entered = (await client.patch(url, json={"start_sprint": options})).json()
    assert entered["sprint"] == plan and entered["practice"]["topic"] == "共享栈"
    assert (await client.patch(url, json={"end_sprint": True})).json() == reading
    other = (await client.post("/api/spaces", json={"subject": "数学一", "chapter": "极限"})).json()
    path = f"/api/spaces/{other['id']}"
    assert (await client.post(path + "/sprint", json=options)).status_code == 409
    assert (await client.patch(path, json={"start_sprint": options})).status_code == 409
    assert (await client.get(path)).json() == other


async def test_unresolved_convention_stops_pending_retests_and_sprints_even_before_batch_submit(
    client,
):
    url, quiz = await open_quiz(client)
    card = (await client.patch(url, json={"study_mode": "practice_one_by_one"})).json()["practice"]
    assert card["topic"] == "循环队列长度"
    await client.patch(url, json={"study_mode": "learn_then_test"})
    await import_conflict(client, url)
    direct = (await client.patch(url, json={"study_mode": "direct_test"})).json()
    assert direct["draft"] == quiz["draft"]
    plan = (await client.post(url + "/sprint", json={"minutes": 10, "focus": card["topic"]})).json()
    assert [item["topic"] for item in plan["covered"]] == ["栈的先进后出", "共享栈"]
    assert all("暂停" in item["reason"] for item in plan["deferred"])
    one = (await client.patch(url, json={"study_mode": "practice_one_by_one"})).json()
    assert one["practice"]["topic"] == "栈的先进后出"
    for action in [
        {"practice_token": card["batch_token"], "response": "C"},
        {"practice": card["topic"], "round_token": card["round_token"]},
    ]:
        assert (await client.patch(url, json=action)).status_code == 409
    _, token, result = await graded_quiz(client)
    assert result["summary"]["retest"]["total"] == 0
    assert (
        await client.patch(url, json={"practice": card["topic"], "round_token": token})
    ).status_code == 409


async def test_rear_variant_and_evidence_follow_the_active_convention_and_do_not_cache_sources(
    client,
):
    url, token, _ = await graded_quiz(client)
    card = await start_practice(client, url, token)
    await client.patch(url, json={"study_mode": "learn_then_test"})
    source = await import_conflict(client, url)
    paused = (await client.patch(url, json={"study_mode": "direct_test"})).json()
    assert paused["practice"] is None
    action = {"practice_token": card["batch_token"], "response": "B"}
    assert (await client.patch(url, json=action)).status_code == 409
    tail = (await client.patch(url, json={"active_convention": "tail"})).json()
    assert "队尾元素" in tail["practice"]["prompt"]
    answered = (await client.patch(url, json=action)).json()
    assert answered["practice"]["feedback"]["answer"] == "B"
    assert answered["practice"]["attempt"]["correct"]
    assert answered["practice"]["feedback"]["citation"]["document"] == "教材"
    assert answered["result"]["summary"]["retest"]["passed"] == 1
    assert "循环队列长度" in answered["result"]["summary"]["evidence"]
    changed = (await client.patch(url, json={"active_convention": "next_slot"})).json()
    assert changed["practice"]["attempt"] == answered["practice"]["attempt"]
    assert changed["practice"]["feedback"]["answer"] == "C"
    assert not changed["practice"]["feedback"]["correct"]
    assert changed["result"]["summary"]["retest"]["passed"] == 0
    assert "循环队列长度" not in changed["result"]["summary"]["evidence"]
    assert (await client.patch(url, json={"active_convention": "tail"})).json() == answered
    await client.delete(f"{url}/documents/{source}")
    restored = (await client.get(url)).json()
    assert "P0" not in str(restored) and restored["practice"]["feedback"]["answer"] == "C"


async def test_all_queue_variants_use_tail_pointers_in_questions_hints_and_feedback(client):
    url, _ = await open_quiz(client)
    await client.patch(url, json={"study_mode": "learn_then_test"})
    await import_conflict(client, url)
    await client.patch(url, json={"active_convention": "tail"})
    _, token, _ = await graded_quiz(client, "跳,?,?,跳,?")
    for topic, keys in [("循环队列长度", "BDC"), ("循环队列判满", "CBA"), ("循环队列判空", "DAA")]:
        for key in keys:
            card = await start_practice(client, url, token, topic)
            assert "队尾元素" in card["prompt"]
            select = {"practice_token": card["batch_token"]}
            for i in (1, 2):
                step = (await client.patch(url, json={**select, "hint": i})).json()
                assert len(step["practice"]["hints"]) == i
            done = (await client.patch(url, json={**select, "response": key})).json()
            assert done["practice"]["attempt"]["correct"]
            assert done["practice"]["feedback"]["citation"]["document"] == "教材"
    assert "队尾下标的后继" in step["practice"]["hints"][0]
    assert "(rear + 1) mod 3 = front" in done["practice"]["feedback"]["explanation"]
    assert done["result"]["summary"]["retest"]["assisted"] == 3


async def test_variant_dispute_and_key_correction_replay_first_retest_and_mastery_evidence(client):
    url, token, _ = await graded_quiz(client)
    first = await start_practice(client, url, token)
    key = {"practice_token": first["batch_token"], "response": "A"}
    original = (await client.patch(url, json=key)).json()
    dispute = {"batch_token": first["batch_token"], "question_id": first["id"], "disputed": True}
    held = (await client.patch(url, json=dispute)).json()
    assert (
        held["practice"]["feedback"]["disputed"] and held["practice"]["feedback"]["correct"] is None
    )
    assert held["result"]["summary"]["retest"]["failed"] == 0
    assert held["result"]["summary"]["retest"]["not_started"] == 3
    assert (await client.patch(url, json={**dispute, "disputed": False})).json() == original
    assert (await client.patch(url, json=dispute)).status_code == 200
    changed = (
        await client.patch(url, json={**dispute, "disputed": False, "corrected_answer": "A"})
    ).json()
    assert changed["practice"]["attempt"] == original["practice"]["attempt"]
    assert changed["practice"]["feedback"]["correct"]
    assert changed["result"]["summary"]["retest"]["passed"] == 1
    next_card = await start_practice(client, url, token)
    second = {"practice_token": next_card["batch_token"], "response": "A"}
    mastered = (await client.patch(url, json=second)).json()
    assert mastered["result"]["summary"]["mastery"]["循环队列长度"] == "provisionally_mastered"
    again = (await client.patch(url, json=dispute)).json()
    assert len(again["result"]["summary"]["evidence"]["循环队列长度"]) == 1
    assert again["result"]["retests"][0]["feedback"]["disputed"]


async def test_sprint_clock_survives_process_restart_and_ends_without_forced_submission(
    client, database_url
):
    url, quiz = await open_quiz(client)
    entered = (await client.patch(url, json={"start_sprint": {"minutes": 10}})).json()
    assert entered["sprint_started_at"].endswith("Z")
    restarted = create_app(database_url)
    async with (
        restarted.router.lifespan_context(restarted),
        AsyncClient(transport=ASGITransport(app=restarted), base_url="http://test") as http,
    ):
        restored = (await http.get(url)).json()
        assert restored["sprint_started_at"] == entered["sprint_started_at"]
        exited = (await http.patch(url, json={"end_sprint": True})).json()
        assert exited == quiz and exited["sprint_started_at"] is None


async def test_scope_keeps_configured_units_and_chapters_after_restart(client, database_url):
    coverage = {"微积分": ["极限", "导数"], "矩阵": ["特征向量"], "概率": []}
    response = await client.post(
        "/api/spaces", json={"subject": "数学一", "chapter": "极限", "coverage": coverage}
    )
    assert response.status_code == 201
    space = response.json()
    assert space["coverage"] == coverage
    url = f"/api/spaces/{space['id']}"
    coverage["概率"] = ["贝叶斯定理"]
    edited = (await client.patch(url, json={"coverage": coverage})).json()
    assert edited["coverage"] == coverage and edited["chapter"] == "极限"
    restarted = create_app(database_url)
    async with (
        restarted.router.lifespan_context(restarted),
        AsyncClient(transport=ASGITransport(app=restarted), base_url="http://test") as http,
    ):
        actual = (await http.get(url)).json()
        assert list(actual["coverage"].items()) == list(coverage.items())
        assert actual["diagram"] is None and not actual["questions"]
        assert "数据结构" not in json.dumps(actual, ensure_ascii=False)


@pytest.mark.parametrize(
    "coverage",
    [{}, {" ": ["极限"]}, {"讲义": ["极限", " "]}, {"讲义": ["导数"]}, {"讲义": ["极限", "极限"]}],
)
async def test_invalid_coverage_never_erases_active_chapter_or_other_units(client, coverage):
    scope = {"subject": "数学一", "chapter": "极限"}
    rejected = await client.post("/api/spaces", json={**scope, "coverage": coverage})
    assert rejected.status_code == 422
    created = (await client.post("/api/spaces", json=scope)).json()
    url = f"/api/spaces/{created['id']}"
    assert (await client.patch(url, json={"coverage": coverage})).status_code == 422
    assert (await client.get(url)).json() == created


async def test_reading_cards_use_only_in_scope_visible_pages_in_this_space(client):
    space = (await client.post("/api/spaces", json={"subject": "数学一", "chapter": "导数"})).json()
    url = f"/api/spaces/{space['id']}"
    pages = {
        "name": "微积分讲义",
        "text": "导数\n导数是变化率\nf′(x) = 2x\n\n不参与复习\n\n求导法则",
    }
    document = (await client.post(url + "/documents", json=pages)).json()
    await client.patch(
        url + "/documents/" + document["id"],
        json={"chapter": "导数", "topics": ["变化率"], "excluded_pages": [2]},
    )
    await client.post(url + "/documents", json={"name": "积分", "text": "积分\n定积分"})
    other = (await client.post("/api/spaces", json={"subject": "数学二", "chapter": "导数"})).json()
    await client.post(
        f"/api/spaces/{other['id']}/documents", json={"name": "私有资料", "text": "导数\n私有例题"}
    )
    state = (await client.get(url)).json()
    assert [card["citation"]["page"] for card in state["cards"]] == [1, 3]
    assert state["cards"][0]["formula"] == "f′(x) = 2x"
    assert state["cards"][0]["citation"]["document_id"] == document["id"]
    assert state["diagram"] is None and not state["questions"] and not state["draft"]
    step = json.loads((await client.get(url + "/steps/0")).text.split("data: ")[1])
    assert "变化率" in step
    for absent in ["私有资料", "不参与复习", "定积分", "队列", "栈顶"]:
        assert absent not in step + json.dumps(state, ensure_ascii=False)
    expanded = await client.patch(url, json={"coverage": {"微积分": ["导数", "积分"]}})
    assert len(expanded.json()["cards"]) == 3
    moved = (await client.patch(url, json={"position": 2})).json()
    assert moved["position"] == 2
    await client.delete(url + "/documents/" + document["id"])
    remaining = (await client.get(url)).json()
    assert remaining["position"] == 0 and len(remaining["cards"]) == 1
    assert "定积分" in remaining["cards"][0]["body"]


async def test_review_sprint_uses_own_scope_and_restores_position_without_inventing_grades(client):
    space = (await client.post("/api/spaces", json={"subject": "英语", "chapter": "时态"})).json()
    url = f"/api/spaces/{space['id']}"
    source = await client.post(
        url + "/documents", json={"name": "语法笔记", "text": "时态\n现在时\n\n过去时\n\n将来时"}
    )
    original = (await client.patch(url, json={"position": 2})).json()
    topics = [card["topic"] for card in original["cards"]]
    request = {"minutes": 10, "estimates": dict.fromkeys(topics, 4), "focus": topics[1]}
    preview = await client.post(url + "/sprint", json=request)
    assert preview.status_code == 200
    plan = preview.json()
    assert [item["topic"] for item in plan["covered"]] == [topics[1], topics[0]]
    assert [item["topic"] for item in plan["deferred"]] == [topics[2]]
    assert all("待补题" in item["reason"] for item in plan["covered"])
    assert (await client.get(url)).json() == original
    active = (await client.patch(url, json={"start_sprint": request})).json()
    assert active["sprint"] == plan and active["sprint_started_at"]
    assert active["position"] == 0 and len(active["cards"]) == 2
    assert "过去时" in active["cards"][0]["body"]
    assert not active["practice"] and not active["result"] and not active["diagram"]
    assert (await client.patch(url, json={"coverage": {"新范围": ["时态"]}})).status_code == 409
    assert (await client.patch(url, json={"position": 2})).status_code == 422
    await client.patch(url, json={"position": 1})
    assert (await client.get(url)).json()["position"] == 1
    assert (await client.patch(url, json={"end_sprint": True})).json() == original
    await client.patch(url, json={"start_sprint": request})
    await client.delete(url + "/documents/" + source.json()["id"])
    after_delete = (await client.get(url)).json()
    assert not after_delete["cards"] and "语法笔记" not in json.dumps(
        after_delete, ensure_ascii=False
    )
    assert not (await client.patch(url, json={"end_sprint": True})).json()["sprint"]


async def test_only_declared_cards_and_confirmed_feedback_offer_the_queue_diagram(client):
    seed = (await client.get("/api/spaces")).json()[0]
    lesson = (await client.get("/api/spaces/" + seed["id"])).json()
    assert lesson["cards"][lesson["position"]]["diagram_type"] == "circular_queue"
    assert lesson["diagram"]["path"] == [6, 7, 0]
    url, quiz = await open_quiz(client)
    assert quiz["diagram"] is None and all("diagram_type" not in q for q in quiz["questions"])
    batch = {**quiz["draft"], "sheet": "A,B?,?,跳,D", "confirm_submission": True}
    result = (await client.post(url + "/submissions", json=batch)).json()
    types = [item.get("diagram_type") for item in result["feedback"]]
    assert types == [None, None, "reserved_slot", None, "circular_queue"]
    custom = (
        await client.post("/api/spaces", json={"subject": "408", "chapter": "栈与队列"})
    ).json()
    local_url = "/api/spaces/" + custom["id"]
    await client.post(local_url + "/documents", json={"name": "自编", "text": "栈与队列\n队列长度"})
    own = (await client.get(local_url)).json()
    assert not own["cards"][0].get("diagram_type") and own["diagram"] is None


async def test_same_id_in_another_topic_does_not_consume_a_variant(client, monkeypatch):
    with monkeypatch.context() as pool:
        pool.setitem(QUESTIONS[0], "id", "queue-length-rear")
        url, token, _ = await graded_quiz(client)
    card = await start_practice(client, url, token)
    assert card["id"] == "queue-length-rear"
    done = await client.patch(url, json={"practice_token": card["batch_token"], "response": "C"})
    assert done.json()["result"]["summary"]["retest"]["passed"] == 1


async def test_variant_keeps_its_original_options_for_pending_and_regraded_attempts(
    client, monkeypatch
):
    url, token, _ = await graded_quiz(client)
    with monkeypatch.context() as pool:
        pool.setitem(VARIANTS[0], "options", ["1", "0", "3", "2"])
        pool.setitem(VARIANTS[0], "answer", "D")
        card = await start_practice(client, url, token)
    assert card["options"] == ["1", "0", "3", "2"]
    assert (await client.get(url)).json()["practice"] == card
    action = {"practice_token": card["batch_token"], "response": "A"}
    initial = (await client.patch(url, json=action)).json()
    assert initial["result"]["summary"]["retest"]["failed"] == 1
    await client.patch(url, json={"study_mode": "learn_then_test"})
    await import_conflict(client, url)
    await client.patch(url, json={"study_mode": "direct_test"})
    changed = (await client.patch(url, json={"active_convention": "tail"})).json()
    retest = changed["result"]["retests"][0]
    assert retest["options"] == card["options"] and retest["prompt"] == card["prompt"]
    assert not retest["attempt"]["correct"] and retest["feedback"]["correct"]
    assert retest["feedback"]["answer"] == "A"
    assert changed["result"]["summary"]["retest"]["passed"] == 1
    assert changed["practice"]["feedback"] == retest["feedback"]


async def test_sprint_does_not_replace_the_first_displayed_retest_after_a_hint(client):
    url, token, _ = await graded_quiz(client, "A,B,D,C,D")
    first = await start_practice(client, url, token)
    action = {"practice_token": first["batch_token"]}
    await client.patch(url, json={**action, "hint": 1})
    start = {"start_sprint": {"brief": True, "focus": first["topic"]}}
    sprint = (await client.patch(url, json=start)).json()["practice"]
    assert sprint["id"] == "queue-length-front"
    answer = {"practice_token": sprint["batch_token"], "response": "A"}
    solved = (await client.patch(url, json=answer)).json()
    assert solved["practice"]["attempt"]["correct"]
    assert solved["result"]["summary"]["retest"]["passed"] == 0
    await client.patch(url, json={"end_sprint": True})
    done = (await client.patch(url, json={**action, "response": "C"})).json()
    rate = done["result"]["summary"]["retest"]
    assert (rate["total"], rate["assisted"], rate["passed"]) == (1, 1, 0)


async def test_sprint_started_from_walkthrough_preserves_first_retest_after_reopening_results(
    client,
):
    url, token, _ = await graded_quiz(client, "A,B,D,C,D")
    await client.patch(url, json={"study_mode": "learn_then_test"})
    start = {"start_sprint": {"brief": True, "focus": "循环队列长度"}}
    first = (await client.patch(url, json=start)).json()["practice"]
    action = {"practice_token": first["batch_token"]}
    await client.patch(url, json={**action, "hint": 1})
    solved = (await client.patch(url, json={**action, "response": "C"})).json()
    assert solved["practice"]["attempt"]["correct"]
    await client.patch(url, json={"end_sprint": True})
    direct = (await client.patch(url, json={"study_mode": "direct_test"})).json()
    assert direct["result"]["summary"]["retest"]["assisted"] == 1
    second = await start_practice(client, url, token)
    fresh = {"practice_token": second["batch_token"], "response": "A"}
    done = (await client.patch(url, json=fresh)).json()
    rate = done["result"]["summary"]["retest"]
    assert (rate["assisted"], rate["passed"]) == (1, 0)


async def test_sprint_on_same_topic_cannot_edit_a_pending_card_or_remove_its_hint(client):
    sample = (await client.get("/api/spaces")).json()[0]
    url = "/api/spaces/" + sample["id"]
    single = (await client.patch(url, json={"study_mode": "practice_one_by_one"})).json()
    card = single["practice"]
    action = {"practice_token": card["batch_token"]}
    await client.patch(url, json={**action, "selection": "A"})
    saved = (await client.patch(url, json={**action, "hint": 1})).json()["practice"]
    start = {"start_sprint": {"brief": True, "focus": card["topic"]}}
    overlay = (await client.patch(url, json=start)).json()["practice"]
    assert overlay["topic"] == card["topic"] and overlay["id"] != card["id"]
    assert not overlay["sheet"] and not overlay["hints"]
    sprint = {"practice_token": overlay["batch_token"]}
    await client.patch(url, json={**sprint, "selection": "B"})
    solved = (await client.patch(url, json={**sprint, "reveal": True})).json()["practice"]
    assert solved["attempt"]["solution_viewed"]
    restored = (await client.patch(url, json={"end_sprint": True})).json()
    assert restored["practice"] == saved
    done = (await client.patch(url, json={**action, "response": "C"})).json()
    assert done["practice"]["attempt"]["hints_used"] == 1
    fresh = (await client.patch(url, json=start)).json()["practice"]
    assert fresh["id"] not in (card["id"], overlay["id"])


async def test_markdown_reading_keeps_the_full_unit_and_short_citation(client):
    space = (await client.post("/api/spaces", json={"subject": "地理", "chapter": "潮汐"})).json()
    url = "/api/spaces/" + space["id"]
    source = "# 潮汐\n\n## 月球\n\n" + "潮位记录。" * 95 + "\n```py\nx = 0\n```"
    doc = (await client.post(
        url + "/documents", json={"name": "Ocean.MD", "text": source}
    )).json()
    assert (doc["chapter"], doc["topics"]) == ("潮汐", ["月球"])
    (card,) = (await client.get(url)).json()["cards"]
    assert card["body"] == card["citation"]["page_text"] == source
    assert card["citation"]["passage"] == source[:400]
    assert not card["formula"]


async def test_same_named_sources_keep_both_pages_in_preview_sprint_and_after_exclusions(client):
    space = (await client.post("/api/spaces", json={"subject": "英语", "chapter": "时态"})).json()
    url = "/api/spaces/" + space["id"]
    documents = []
    for body in ("现在时", "过去时"):
        response = await client.post(
            url + "/documents", json={"name": "语法笔记", "text": "时态\n" + body}
        )
        documents.append(response.json()["id"])
    options = {"minutes": 10}
    preview = (await client.post(url + "/sprint", json=options)).json()
    assert len({item["topic"] for item in preview["covered"]}) == 2
    active = (await client.patch(url, json={"start_sprint": options})).json()
    assert {card["citation"]["document_id"] for card in active["cards"]} == set(documents)
    assert {card["body"] for card in active["cards"]} == {"时态\n现在时", "时态\n过去时"}
    await client.delete(url + "/documents/" + documents[0])
    remaining = (await client.get(url)).json()
    assert len(remaining["cards"]) == len(remaining["sprint"]["covered"]) == 1
    assert remaining["cards"][0]["citation"]["document_id"] == documents[1]


async def test_excluding_a_prior_page_during_sprint_retains_reading_page_identity(client):
    space = (await client.post("/api/spaces", json={"subject": "英语", "chapter": "时态"})).json()
    url = "/api/spaces/" + space["id"]
    doc = (
        await client.post(
            url + "/documents",
            json={"name": "语法笔记", "text": "时态\n现在时\n\n过去时\n\n将来时"},
        )
    ).json()
    await client.patch(url, json={"position": 1})
    await client.patch(url, json={"start_sprint": {"minutes": 10}})
    await client.patch(
        url + "/documents/" + doc["id"],
        json={"chapter": "时态", "topics": ["语法"], "excluded_pages": [1]},
    )
    active = (await client.get(url)).json()
    assert [card["citation"]["page"] for card in active["cards"]] == [2]
    restored = (await client.patch(url, json={"end_sprint": True})).json()
    assert restored["cards"][restored["position"]]["citation"]["page"] == 2
    assert "现在时" not in json.dumps(restored, ensure_ascii=False)


async def test_sprint_rejects_a_replacement_document_with_the_same_name_chapter_and_page(client):
    space = (await client.post("/api/spaces", json={"subject": "英语", "chapter": "时态"})).json()
    url = "/api/spaces/" + space["id"]
    notes = {"name": "语法", "text": "时态\n过去时"}
    original = (await client.post(url + "/documents", json=notes)).json()
    options = {"minutes": 10}
    plan = (await client.post(url + "/sprint", json=options)).json()
    await client.delete(url + "/documents/" + original["id"])
    await client.post(url + "/documents", json={**notes, "text": "时态\n将来时"})
    rejected = await client.patch(url, json={"start_sprint": options, "confirmed_plan": plan})
    assert rejected.status_code == 409 and "重新预览" in rejected.text
    assert not (await client.get(url)).json()["sprint"]


async def test_confirming_stale_sprint_cannot_replace_an_excluded_page_with_an_unapproved_one(
    client,
):
    space = (await client.post("/api/spaces", json={"subject": "英语", "chapter": "时态"})).json()
    url = "/api/spaces/" + space["id"]
    doc = (
        await client.post(
            url + "/documents",
            json={"name": "语法笔记", "text": "时态\n现在时\n\n过去时\n\n将来时"},
        )
    ).json()
    options = {"minutes": 10}
    plan = (await client.post(url + "/sprint", json=options)).json()
    await client.patch(
        url + "/documents/" + doc["id"],
        json={"chapter": "时态", "topics": ["语法"], "excluded_pages": [1]},
    )
    command = {"start_sprint": options, "confirmed_plan": plan}
    rejected = await client.patch(url, json=command)
    assert rejected.status_code == 409 and "重新预览" in rejected.json()["detail"]
    assert not (await client.get(url)).json()["sprint"]
    current = (await client.post(url + "/sprint", json=options)).json()
    new = (await client.patch(url, json={**command, "confirmed_plan": current})).json()
    assert [card["citation"]["page"] for card in new["cards"]] == [2, 3]


async def test_sprint_from_reader_preserves_paused_remediation_and_retests_the_graded_round(client):
    url, token, _ = await graded_quiz(client)
    card = await start_practice(client, url, token, "循环队列判空")
    select = {"practice_token": card["batch_token"], "selection": "A?"}
    pending = (await client.patch(url, json=select)).json()["practice"]
    reader = (await client.patch(url, json={"study_mode": "learn_then_test"})).json()
    assert reader["result"] is None and not reader["practice"]
    start = {"start_sprint": {"minutes": 10, "focus": "循环队列长度"}}
    overlay = (await client.patch(url, json=start)).json()
    assert overlay["practice"]["round_token"] == token
    await client.patch(
        url, json={"practice_token": overlay["practice"]["batch_token"], "response": "C"}
    )
    assert (await client.patch(url, json={"end_sprint": True})).json() == reader
    restored = (await client.patch(url, json={"study_mode": "direct_test"})).json()
    assert restored["practice"] == pending
    assert restored["result"]["summary"]["retest"]["passed"] == 1


async def test_disputed_variant_can_be_withdrawn_and_corrected_after_a_new_round(client):
    url, token, _ = await graded_quiz(client)
    card = await start_practice(client, url, token, "循环队列判空")
    passed = (
        await client.patch(url, json={"practice_token": card["batch_token"], "response": "C"})
    ).json()
    original = passed["result"]["retests"][0]
    assert passed["result"]["summary"]["retest"]["passed"] == 1
    dispute = {"batch_token": card["batch_token"], "question_id": card["id"], "disputed": True}
    assert (await client.patch(url, json=dispute)).status_code == 200
    await client.patch(url, json={"restart_batch": token})
    _, _, skipped = await graded_quiz(client, "跳,跳,跳,跳,跳")
    withdrawal = await client.patch(url, json={**dispute, "disputed": False})
    assert withdrawal.status_code == 200
    current = withdrawal.json()["result"]
    assert (
        current["retests"] == [original] and current["retests"][0]["attempt"] == original["attempt"]
    )
    assert current["summary"]["retest"] == skipped["summary"]["retest"]
    assert current["summary"]["retest"]["total"] == 0
    assert current["summary"]["mastery"]["循环队列判空"] == "verified_once"
    assert (await client.patch(url, json=dispute)).status_code == 200
    corrected = (
        await client.patch(url, json={**dispute, "disputed": False, "corrected_answer": "D"})
    ).json()["result"]
    assert corrected["retests"][0]["attempt"] == original["attempt"]
    assert not corrected["retests"][0]["feedback"]["correct"]
    assert corrected["summary"]["mastery"]["循环队列判空"] == "needs_remediation"
    assert corrected["summary"]["retest"] == skipped["summary"]["retest"]


async def test_skipping_the_regular_card_does_not_strand_an_unsubmitted_sprint(client):
    url, token, _ = await graded_quiz(client)
    regular = await start_practice(client, url, token)
    topic = regular["topic"]
    start = {"start_sprint": {"brief": True, "focus": topic}}
    sprint = (await client.patch(url, json=start)).json()["practice"]
    select = {"practice_token": sprint["batch_token"], "selection": "A?"}
    pending = (await client.patch(url, json=select)).json()["practice"]
    await client.patch(url, json={"end_sprint": True})
    skip = {"practice_token": regular["batch_token"], "response": "跳"}
    skipped = (await client.patch(url, json=skip)).json()
    assert topic not in skipped["result"]["summary"]["queue"]
    assert topic in skipped["pending_retests"]
    assert await start_practice(client, url, token) == pending
    finish = {"practice_token": sprint["batch_token"], "response": "A?"}
    assert (await client.patch(url, json=finish)).json()["practice"]["attempt"]["correct"]
    assert (
        await client.request("DELETE", url + "/history", json={"confirm": True})
    ).status_code == 204


async def test_skipping_in_a_sprint_does_not_strand_the_previous_unsubmitted_retest(client):
    url, token, _ = await graded_quiz(client)
    card = await start_practice(client, url, token)
    selection = {"practice_token": card["batch_token"], "selection": "C"}
    saved = (await client.patch(url, json=selection)).json()["practice"]
    start = {"start_sprint": {"brief": True, "focus": card["topic"]}}
    overlay = (await client.patch(url, json=start)).json()["practice"]
    assert overlay["id"] != card["id"] and overlay["topic"] == card["topic"]
    skip = {"practice_token": overlay["batch_token"], "response": "跳"}
    assert (await client.patch(url, json=skip)).status_code == 200
    restored = (await client.patch(url, json={"end_sprint": True})).json()
    assert restored["practice"] == saved
    assert card["topic"] not in restored["result"]["summary"]["queue"]
    await client.patch(url, json={"pause_practice": card["batch_token"]})
    assert await start_practice(client, url, token) == saved
    answer = {"practice_token": card["batch_token"], "response": "C"}
    assert (await client.patch(url, json=answer)).json()["practice"]["feedback"]["correct"]
    again = {"practice": card["topic"], "round_token": token}
    assert (await client.patch(url, json=again)).status_code == 409
    deleted = await client.request("DELETE", url + "/history", json={"confirm": True})
    assert deleted.status_code == 204


async def test_restored_pending_variant_remains_editable_when_sprint_already_promoted_its_topic(
    client,
):
    url, token, _ = await graded_quiz(client)
    first = await start_practice(client, url, token)
    await client.patch(url, json={"practice_token": first["batch_token"], "response": "C"})
    second = await start_practice(client, url, token)
    selection = {"practice_token": second["batch_token"], "selection": "A"}
    saved = (await client.patch(url, json=selection)).json()["practice"]
    spec = {"start_sprint": {"brief": True, "focus": "循环队列长度"}}
    sprint = (await client.patch(url, json=spec)).json()["practice"]
    assert sprint["id"] == "queue-length-after-pop"
    assert (await client.patch(url, json=selection)).status_code == 409
    await client.patch(url, json={"practice_token": sprint["batch_token"], "response": "D"})
    restored = (await client.patch(url, json={"end_sprint": True})).json()
    assert restored["practice"] == saved
    assert restored["result"]["summary"]["mastery"][second["topic"]] == "provisionally_mastered"
    answer = {"practice_token": second["batch_token"], "response": "A"}
    submitted = await client.patch(url, json=answer)
    assert submitted.status_code == 200
    assert submitted.json()["practice"]["feedback"]["correct"]
    assert submitted.json()["result"]["summary"]["retest"]["passed"] == 1
    assert (await client.patch(url, json=answer)).json() == submitted.json()
    assert (
        await client.patch(url, json={"practice": second["topic"], "round_token": token})
    ).status_code == 409


@pytest.mark.parametrize(
    "start", [{"study_mode": "practice_one_by_one"}, {"start_sprint": {"minutes": 10}}]
)
async def test_individual_and_sprint_grades_can_be_disputed_and_revisited_after_submission(
    client, start
):
    url, draft = await open_quiz(client)
    session = (await client.patch(url, json=start)).json()
    card = session["practice"]
    answered = (
        await client.patch(url, json={"practice_token": card["batch_token"], "response": "C"})
    ).json()
    record = answered["practice"]["attempt"]
    dispute = {"batch_token": card["batch_token"], "question_id": card["id"], "disputed": True}
    held = await client.patch(url, json=dispute)
    assert held.status_code == 200
    assert held.json()["practice"]["feedback"]["disputed"]
    assert held.json()["practice"]["attempt"] == record
    assert held.json()["sprint"] == session["sprint"]
    assert (await client.patch(url, json={**dispute, "disputed": False})).json() == answered
    assert (await client.patch(url, json=dispute)).status_code == 200
    leave = {"end_sprint": True} if session["sprint"] else {"study_mode": "direct_test"}
    restored = (await client.patch(url, json=leave)).json()
    assert restored["draft"] == draft["draft"]
    assert "feedback" not in json.dumps(restored)
    _, _, skipped = await graded_quiz(client, "跳,跳,跳,跳,跳")
    assert skipped["retests"][0]["attempt"] == record
    assert skipped["retests"][0]["feedback"]["disputed"]
    correction = {**dispute, "disputed": False, "corrected_answer": "D"}
    updated = (await client.patch(url, json=correction)).json()["result"]
    assert not updated["retests"][0]["feedback"]["correct"]
    assert updated["retests"][0]["attempt"] == record
    assert updated["summary"]["retest"]["total"] == 0
