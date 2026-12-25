import base64
import hashlib
import json
import sqlite3
from contextlib import asynccontextmanager
from io import BytesIO
from time import monotonic

from conftest import events, workbench_client
from httpx import AsyncClient, MockTransport, Response
from PIL import Image

from verafolio.tutor import OpenAICompatibleLLM


def chunks(*choices, done=True, usage=None):
    data = [json.dumps({"choices": [choice]}) for choice in choices]
    if usage is not None:
        data.append(json.dumps({"choices": [], "usage": usage}))
    if done:
        data.append("[DONE]")
    return Response(200, text="".join(f"data: {frame}\n\n" for frame in data))


@asynccontextmanager
async def tutoring(database_url, responses, *, usage_path=None, clock=monotonic, **settings):
    calls = []

    async def provider(request):
        body = json.loads(request.content)
        if "stream" not in body:
            assert body["messages"] == [{"role": "user", "content": "Reply OK"}]
            return Response(200, json={"choices": [{"message": {"content": "OK"}}]})
        calls.append((request.url.host, body))
        response = responses.pop(0)
        return await response(client, space) if callable(response) else response

    async with (
        AsyncClient(base_url="https://first.test/", transport=MockTransport(provider)) as first,
        AsyncClient(base_url="https://second.test/", transport=MockTransport(provider)) as second,
        workbench_client(database_url, llm=OpenAICompatibleLLM(first, "A", backups=[second], usage_path=usage_path, clock=clock)) as client,
    ):
        space = "/api/spaces/" + (await client.get("/api/spaces")).json()[0]["id"]
        saved = await client.put(space + "/middleware", json={"main": "A", "task": "B", **settings})
        assert saved.status_code == 200
        yield client, space, calls


SECOND = {"provider": "https://second.test/", "model": "C"}


async def preview(client, space, **extra):
    response = await client.post(space + "/tutor/preview", json={"query": "循环队列", **extra})
    assert response.status_code == 200
    return response.json()


async def send(client, space, data, *indexes):
    body = {"token": data["token"], "confirm": True, "backups": indexes}
    return events(await client.post(space + "/tutor/stream", json=body))


async def test_gateway_cache_breakpoints_scope_to_stable_system_and_tools(database_url):
    other = {**SECOND, "model": "anthropic/example"}
    responses = [Response(503), chunks({"delta": {"content": "done"}})]
    async with tutoring(database_url, responses, backups=[other]) as (client, space, calls):
        assert (await send(client, space, await preview(client, space), 0))[-1][0] == "done"
        normal, gateway = [request for _, request in calls]
        assert "cache_control" not in json.dumps(normal)
        system, user = gateway["messages"]
        assert system["content"] == [{"type": "text", "text": normal["messages"][0]["content"],
                                      "cache_control": {"type": "ephemeral"}}]
        assert gateway["tools"][-1] == {**normal["tools"][-1], "cache_control": {"type": "ephemeral"}}
        assert user == normal["messages"][-1]


async def test_only_granted_models_receive_study_data_before_first_token(database_url):
    ok = chunks({"delta": {"content": "second"}})
    async with tutoring(database_url, [Response(503), ok], backups=[SECOND]) as (client, space, calls):
        data = await preview(client, space)
        assert data["backups"] == [SECOND] and not calls
        assert (await send(client, space, data))[-1][0] == "error"
        assert [host for host, _ in calls] == ["first.test"]
        frames = await send(client, space, data, 0)
        assert [host for host, _ in calls] == ["first.test", "second.test"]
        assert ("delta", {"text": "second"}) in frames and frames[-1][0] == "done"
        assert calls[-1][1]["model"] == "C"
        assert (await client.delete(space + "/tutor/consent")).status_code == 204
        stale = {"token": data["token"], "confirm": True, "backups": [0]}
        assert (await client.post(space + "/tutor/stream", json=stale)).status_code == 409
        assert len(calls) == 2


async def test_continue_only_same_model_with_reasoning_and_no_failover_midstream(database_url):
    fragment = chunks({"delta": {"reasoning_content": "private", "content": "one"},
                       "finish_reason": "length"})
    rest = chunks({"delta": {"content": "two"}, "finish_reason": "stop"})
    broken = chunks({"delta": {"reasoning_content": "internal"}}, done=False)
    async with tutoring(database_url, [fragment, rest, broken], backups=[SECOND]) as session:
        client, space, calls = session
        data = await preview(client, space)
        frames = await send(client, space, data, 0)
        assert [d["text"] for e, d in frames if e == "delta"] == ["one", "two"]
        assert frames[-1][0] == "done" and "private" not in str(frames)
        replay = calls[1][1]["messages"][-2]
        assert replay == {"role": "assistant", "content": "one", "reasoning_content": "private"}
        assert (await send(client, space, data, 0))[-1][0] == "error"
        assert [host for host, _ in calls] == ["first.test"] * 3


async def test_selection_continues_only_with_its_own_live_approval(database_url):
    fragment = chunks({"delta": {"content": "first ", "reasoning_content": "private"}, "finish_reason": "length"})
    rest = chunks({"delta": {"content": "second"}, "finish_reason": "stop"})

    async def revoke(client, space):
        assert (await client.delete(space + "/tutor/consent")).status_code == 204
        return fragment

    responses = [fragment, rest, revoke]
    async with tutoring(database_url, responses, backups=[SECOND]) as (client, space, calls):
        study = space + "/study"
        unit = (await client.get(study)).json()["outline"][0]
        del unit["title"]
        anchor = dict(unit, field="source", start=2, quote="linear list")
        draft = {"anchor": anchor, "query": "How?", "note": "Write a short definition."}
        url = study + "/selection"

        async def approve():
            preview = (await client.post(url, json=dict(draft, preview=True))).json()["preview"]
            return dict(draft, consent=preview)

        approved = await approve()
        generated = await client.post(url, json=approved)
        assert generated.status_code == 200, generated.text
        assert generated.json()["turns"][-1]["answer"] == "first second"
        assert "private" not in generated.text
        assert (await client.post(url, json=approved)).status_code == 409
        assert calls[1][1]["messages"][-2] == {
            "role": "assistant", "content": "first ", "reasoning_content": "private",
        }
        revoked = await approve()
        assert (await client.post(url, json=revoked)).status_code == 409
        assert (await client.post(url, json=revoked)).status_code == 409
        history = (await client.post(url, json={"anchor": anchor})).json()["turns"]
        assert len(history) == 1
        assert [(host, body["model"]) for host, body in calls] == [("first.test", "A")] * 3
        assert all("tools" not in body for _, body in calls)


async def test_reasoning_budget_recovery_has_exactly_one_configured_retry(database_url):
    for policy in ("stop", "prompt", "increase_output_budget"):
        exhausted = lambda: chunks({"delta": {"reasoning_content": "hidden"}, "finish_reason": "length"})
        async with tutoring(database_url, [exhausted(), exhausted()], recovery=policy) as session:
            client, space, calls = session
            frames = await send(client, space, await preview(client, space))
            assert frames[-1][0] == "error" and "推理" in frames[-1][1]["text"]
            assert len(calls) == (1 if policy == "stop" else 2)
            if policy == "prompt":
                assert calls[1][1]["messages"][-1] != calls[0][1]["messages"][-1]
                assert calls[1][1]["max_tokens"] == calls[0][1]["max_tokens"]
            if policy == "increase_output_budget":
                assert calls[1][1]["max_tokens"] > calls[0][1]["max_tokens"]


async def test_reasoning_exhaustion_on_last_continuation_never_switches_provider(database_url):
    replies = [
        chunks({"delta": {"content": "one"}, "finish_reason": "length"}),
        chunks({"delta": {"content": "two"}, "finish_reason": "length"}),
        chunks({"delta": {"reasoning_content": "private"}, "finish_reason": "length"}),
        chunks({"delta": {"content": "unwanted"}}),
    ]
    async with tutoring(database_url, replies, backups=[SECOND], recovery="prompt") as (client, space, calls):
        frames = await send(client, space, await preview(client, space), 0)
        assert [host for host, _ in calls] == ["first.test"] * 3
        assert not any(e == "delta" for e, _ in frames)
        assert frames[-1][0] == "error" and "推理" in frames[-1][1]["text"]


async def test_unclosed_reasoning_is_not_an_answer_or_continuation(database_url):
    exhausted = chunks({"delta": {"content": "<Th"}},
                       {"delta": {"content": "ink>private"}, "finish_reason": "length"})
    answer = chunks({"delta": {"content": "<think>notes</think>ready"}, "finish_reason": "stop"})
    async with tutoring(database_url, [exhausted, answer], recovery="increase_output_budget") as (client, space, calls):
        frames = await send(client, space, await preview(client, space))
        assert [body["max_tokens"] for _, body in calls] == [4096, 8192]
        assert calls[1][1]["messages"] == calls[0][1]["messages"]
        assert [d["text"] for e, d in frames if e == "delta"] == ["ready"]
        next_turn = await preview(client, space, context=frames[-1][1]["context"])
        assert next_turn["history"][-1] == {"role": "assistant", "content": "ready"}


async def test_hidden_reasoning_reported_only_in_usage_stays_on_same_model(database_url):
    usage = {"prompt_tokens": 16, "completion_tokens": 4096,
             "completion_tokens_details": {"reasoning_tokens": 4096}}
    exhausted = chunks({"delta": {}, "finish_reason": "length"}, usage=usage)
    async with tutoring(database_url, [exhausted, chunks({"delta": {"content": "ok"}})],
                        backups=[SECOND], recovery="increase_output_budget") as (client, space, calls):
        assert (await send(client, space, await preview(client, space), 0))[-1][0] == "done"
        assert [(host, req["max_tokens"]) for host, req in calls] == [("first.test", 4096), ("first.test", 8192)]


QUESTION = {"id": "q1", "prompt": "Which?", "options": ["A", "B"],
            "multi_select": False, "allow_free_text": True}


def ask(arguments, finish="tool_calls", split=8, first_finish=None):
    return chunks(
        {"delta": {"tool_calls": [{"index": 0, "id": "ask1", "type": "function",
            "function": {"name": "ask_user", "arguments": arguments[:split]}}]},
         "finish_reason": first_finish},
        {"delta": {"tool_calls": [{"index": 0, "function": {"arguments": arguments[split:]}}]},
         "finish_reason": finish},
    )


async def test_stream_previews_complete_questions_but_never_dispatches_a_partial_card(database_url):
    first = {**QUESTION, "prompt": "Is } a closing brace?"}
    args = json.dumps({"questions": [first, {**QUESTION, "id": "next"}]})
    split = args.index('"next"') + 3
    replies = [ask(args, split=split), ask(args[:split], split=split)]
    async with tutoring(database_url, replies) as (client, space, calls):
        data = await preview(client, space)
        for complete in (True, False):
            frames = await send(client, space, data)
            drafts = [d["questions"] for e, d in frames if e == "ask_user_draft"]
            if complete:
                assert drafts[0] == [first]
            else:
                assert not drafts
            assert sum(e == "ask_user" for e, _ in frames) == int(complete)
            assert frames[-1][0] == ("done" if complete else "error")
        assert len(calls) == 2


async def test_tool_dispatch_requires_whole_valid_schema_and_allows_one_correction(database_url):
    valid = json.dumps({"questions": [QUESTION]})
    bad = json.dumps({"questions": [{**QUESTION, "multi_select": "yes"}]})
    responses = [ask("{}"), ask(valid), ask(valid, "length"), ask(valid[:-1]), ask(bad), ask("{}"), ask("{}"),
                 ask(valid, first_finish="length")]
    async with tutoring(database_url, responses, backups=[SECOND]) as session:
        client, space, calls = session
        data = await preview(client, space)
        frames = await send(client, space, data, 0)
        assert [d for e, d in frames if e == "ask_user"] == [{"call_id": "ask1", "questions": [QUESTION]}]
        assert frames[-1][0] == "done" and any(e == "ask_user_draft" for e, _ in frames)
        assert calls[0][1]["tools"] == calls[1][1]["tools"]
        assert "questions" in calls[1][1]["messages"][-1]["content"]
        for count in (3, 4, 5, 7, 8):
            frames = await send(client, space, data, 0)
            assert frames[-1][0] == "error" and not any(e == "ask_user" for e, _ in frames)
            assert len(calls) == count and calls[-1][0] == "first.test"


async def test_clarification_reuses_disclosed_sources_when_answer_has_no_search_match(database_url):
    replies = [ask(json.dumps({"questions": [QUESTION]})), chunks({"delta": {"content": "ok"}})]
    async with tutoring(database_url, replies) as (client, space, calls):
        data = await preview(client, space)
        frames = await send(client, space, data)
        next_turn = await preview(client, space, query="B", context=frames[-1][1]["context"])
        assert next_turn["passages"] == data["passages"]
        assert "Which?" in next_turn["history"][-1]["content"] and len(calls) == 1
        assert (await send(client, space, next_turn))[-1][0] == "done"
        assert calls[-1][1]["messages"][1:-1] == next_turn["history"]


async def test_malformed_first_tool_delta_never_authorizes_failover(database_url):
    broken = chunks({"delta": {"tool_calls": [{"index": 9, "id": "call", "function": {"name": "ask_user"}}]}})
    empty = chunks({"delta": {"tool_calls": []}, "finish_reason": "tool_calls"})
    async with tutoring(database_url, [broken, empty, chunks({"delta": {"content": "unwanted"}})],
                        backups=[SECOND]) as (client, space, calls):
        for _ in range(2):
            frames = await send(client, space, await preview(client, space), 0)
            assert frames[-1][0] == "error" and not any(e == "ask_user" for e, _ in frames)
        assert [host for host, _ in calls] == ["first.test", "first.test"]


async def test_closing_only_reasoning_tag_before_grounded_json(database_url):
    responses = []
    async with tutoring(database_url, responses) as (client, space, calls):
        doc = {"name": "标签", "text": "栈与队列\n推理结束标签 </thinking>"}
        assert (await client.post(space + "/documents", json=doc)).status_code == 201
        data = await preview(client, space, query="推理结束标签")
        assert "</thinking>" in data["passages"][0]["passage"]
        answer = {"answer": "使用 `</thinking>` 结束推理 [1]", "citations": [{"id": 1, "quote": "</thinking>"}]}
        responses.append(chunks(
            {"delta": {"content": "scratch</thin"}},
            {"delta": {"content": "king>" + json.dumps(answer)}},
        ))
        frames = await send(client, space, data)
        assert frames[-1][1]["metrics"]["status"] == "first_pass"
        assert frames[-1][1]["citations"][0]["citation_id"] == 1
        assert "scratch" not in str(frames) and len(calls) == 1
        assert [d["text"] for e, d in frames if e == "delta"] == [answer["answer"]]
        followup = await preview(client, space, context=frames[-1][1]["context"])
        assert followup["history"][-1]["content"] == answer["answer"]


async def test_only_disclosed_recent_history_is_replayed_and_revocation_clears_it(database_url):
    responses = [chunks({"delta": {"content": f"<think>secret</think>{i}<Thinking>secret</Thinking><think>hidden"}})
                 for i in range(6)]
    responses[0] = chunks({"delta": {"content": "secret"}}, {"delta": {"content": "</thinking>0"}})
    async with tutoring(database_url, responses) as session:
        client, space, calls = session
        data = await preview(client, space)
        assert data["budget"]["materials"] > 0 and data["budget"]["memory"] == 0
        assert not data["history"] and not calls
        for i in range(6):
            frames = await send(client, space, data)
            body = calls[-1][1]
            assert body["messages"][1:-1] == data["history"]
            assert body["messages"][0] == calls[0][1]["messages"][0]
            assert body["tools"] == calls[0][1]["tools"]
            assert body["prompt_cache_key"] == calls[0][1]["prompt_cache_key"]
            context = frames[-1][1]["context"]
            data = await preview(client, space, context=context)
            assert data["history"][-1] == {"role": "assistant", "content": str(i)}
            assert "secret" not in str(data) and "hidden" not in str(data)
        assert len(data["history"]) == 8
        await client.delete(space + "/tutor/consent")
        expired = await client.post(space + "/tutor/preview", json={"query": "循环队列", "context": context})
        assert expired.status_code == 409


async def test_usage_counts_are_local_numeric_only(database_url, tmp_path):
    path = tmp_path / "usage.sqlite3"
    usage = {"prompt_tokens": 91, "completion_tokens": 31, "prompt_cache_hit_tokens": 27,
             "completion_tokens_details": {"reasoning_tokens": 12}, "other": "sensitive"}
    fragment = chunks({"delta": {"content": "sensitive"}, "finish_reason": "length"}, usage=usage)
    rest = chunks({"delta": {"content": "end"}, "finish_reason": "stop"},
                  usage={"prompt_tokens": 122, "completion_tokens": 1, "prompt_tokens_details": {"cached_tokens": 91}})
    async with tutoring(database_url, [fragment, rest], usage_path=path, backups=[SECOND]) as (client, space, calls):
        frames = await send(client, space, await preview(client, space), 0)
        assert frames[-1][0] == "done"
        assert [(host, body["model"]) for host, body in calls] == [("first.test", "A")] * 2
        assert all(body["stream_options"]["include_usage"] for _, body in calls)
    with sqlite3.connect(path) as db:
        rows = db.execute("SELECT * FROM usage ORDER BY rowid").fetchall()
        assert [row[:4] for row in rows] == [(91, 31, 27, 12), (122, 1, 91, 0)]
        assert all(len(row) == 6 and 0 <= row[4] <= row[5] for row in rows)
    assert b"sensitive" not in path.read_bytes()


async def test_reconfiguring_during_generation_blocks_additional_disclosure(database_url):
    async def reconfigure(client, space):
        changed = await client.put(space + "/middleware", json={"main": "different", "task": "B"})
        assert changed.status_code == 200
        return Response(503)

    async with tutoring(database_url, [reconfigure, chunks({"delta": {"content": "invalid"}})],
                        backups=[SECOND]) as (client, space, calls):
        result = await send(client, space, await preview(client, space), 0)
        assert len(calls) == 1
        assert result[-1][0] == "error"


async def test_cooldown_escalates_and_resets_after_success(database_url):
    now = 0
    ok = chunks({"delta": {"content": "ok"}})
    async with tutoring(database_url, [Response(503) for _ in range(3)] + [ok, Response(503), ok],
                        clock=lambda: now) as (client, space, calls):
        data = await preview(client, space)
        for attempt, delay in enumerate((60, 300, 900, 60)):
            assert (await send(client, space, data))[-1][0] == "error"
            now += delay - 1
            assert (await send(client, space, data))[-1][0] == "error"
            assert len(calls) == attempt + 1 + (attempt == 3)
            now += 1
            if delay == 900 or attempt == 3:
                assert (await send(client, space, data))[-1][0] == "done"


async def test_catalog_and_multimodal_chat_bind_selection_and_search_to_one_turn(database_url):
    calls = []

    async def handler(request):
        assert request.url.host == "dashscope.aliyuncs.com"
        if request.method == "GET":
            assert request.url.path.endswith("/models")
            return Response(200, json={"data": [{"id": "qwen-plus"}, {"id": "qwen3.5-plus"}, {"id": "qwen-plus"}]})
        body = json.loads(request.content)
        if not body.get("stream"):
            return Response(200, json={"choices": [{"message": {"content": "OK"}}]})
        calls.append(body)
        return chunks({"delta": {"content": "Answer"}, "finish_reason": "stop"})

    buffer = BytesIO()
    Image.new("RGB", (2, 2)).save(buffer, format="PNG")
    image = "data:image/png;base64," + base64.b64encode(buffer.getvalue()).decode()
    hashed = hashlib.sha256(json.dumps(image).encode()).hexdigest()
    async with (
        AsyncClient(base_url="https://dashscope.aliyuncs.com/compatible-mode/v1/", transport=MockTransport(handler)) as upstream,
        workbench_client(database_url, llm=OpenAICompatibleLLM(upstream, "qwen-plus")) as client,
    ):
        space = "/api/spaces/" + (await client.get("/api/spaces")).json()[0]["id"]
        path = space + "/middleware"
        settings = {"main": "qwen-plus", "task": "custom", "web_search": True}
        assert (await client.put(path, json=settings)).status_code == 200
        listed = await client.get(path + "/models")
        assert listed.json() == ["qwen-plus", "qwen3.5-plus"]
        assert (await client.get(path + "?models_only=true")).json()["models"]["available"] == listed.json()
        ask = {"query": "循环队列", "web_search": True, "mode": "Solve",
               "image_hashes": [hashed] * 5, "study_goal": "复习 408"}
        preview_url = space + "/tutor/preview"
        for invalid in [{"study_goal": "超" * 161}, {"source_scope": "all"}, {"image_hashes": [hashed] * 17}]:
            assert (await client.post(preview_url, json=ask | invalid)).status_code == 422
        assert (await client.post(preview_url, json={**ask, "model_role": "task"})).status_code == 422
        assert (await client.post(preview_url, json={**ask, "model_role": SECOND})).status_code == 422
        selected = {"provider": str(upstream.base_url), "model": "qwen3.5-plus"}
        review = await preview(client, space, **ask, model_role=selected)
        assert review["model"] == selected["model"] and not calls
        assert "## 验算" in review["playbook"]
        send_url = space + "/tutor/stream"
        body = {"token": review["token"], "confirm": True}
        assert (await client.post(send_url, json={**body, "images": [image] * 17})).status_code == 422
        assert (await client.post(send_url, json={**body, "images": [image] * 4})).status_code == 409
        assert not calls
        frames = events(await client.post(send_url, json={**body, "images": [image] * 5}))
        assert frames[-1][0] == "done"
        assert calls[0]["model"] == selected["model"] and calls[0]["enable_search"] is True
        assert review["playbook"] in calls[0]["messages"][0]["content"]
        content = calls[0]["messages"][-1]["content"]
        assert json.loads(content[0]["text"])["study_goal"] == ask["study_goal"]
        assert content[1:] == [{"type": "image_url", "image_url": {"url": image}}] * 5
        context = frames[-1][1]["context"]
        assert (await client.post(preview_url, json={"query": "再解释", "context": context})).status_code == 409
        follow = await preview(client, space, context=context, web_search=False, study_goal=ask["study_goal"])
        assert (await send(client, space, follow))[-1][0] == "done"
        assert not calls[1]["enable_search"] and calls[1]["model"] == "qwen-plus"
        assert image not in json.dumps(calls[1]) and "Answer" in json.dumps(calls[1])


async def test_overview_only_sends_readable_positions_and_hides_closed_quiz_sources(client):
    url = "/api/spaces"
    sample = (await client.get(url)).json()[0]["id"]
    sample_path = f"{url}/{sample}"
    await client.post(sample_path + "/documents", json={"name": "答案.md", "text": "秘密答案"})
    draft = (await client.patch(sample_path, json={"study_mode": "direct_test"})).json()["draft"]
    space = (await client.post(url, json={"subject": "数学", "chapter": "导数"})).json()["id"]
    docs = f"{url}/{space}/documents"
    response = await client.post(docs, json={"name": "讲义.md", "text": "# 导数\n隐藏页\n\n可读第一页\n\n可读第二页"})
    source = response.json()["id"]
    await client.patch(f"{docs}/{source}", json={"chapter": "导数", "topics": [], "excluded_pages": [1]})
    await client.post(docs, json={"name": "附录.md", "text": "# 其他\n范围外"})
    assert (await client.patch(f"{url}/{space}", json={"position": 1})).status_code == 200
    reply = await client.get(url + "/overview")
    assert reply.status_code == 200 and reply.headers["cache-control"] == "no-store"
    overview = {row["id"]: row for row in reply.json()}
    assert set(overview) == {sample, space}
    assert overview[sample]["pending"] and overview[sample]["kind"] == "practice"
    assert not overview[sample]["sources"]
    assert overview[space]["kind"] == "reading" and not overview[space]["pending"]
    assert overview[space]["position"] == overview[space]["total"] == 2
    assert {"id": source, "name": "讲义.md", "count": 2, "page": 2} in overview[space]["sources"]
    assert all(word not in reply.text for word in ["秘密答案", "隐藏页", "可读第一页", "范围外", "batch_token"])
    assert (await client.get(sample_path)).json()["draft"] == draft
    batch = {**draft, "sheet": "A,B,D,C,B", "confirm_submission": True}
    assert (await client.post(sample_path + "/submissions", json=batch)).status_code == 200
    reviewed = (await client.get(url + "/overview")).json()[0]
    assert reviewed["id"] == sample and reviewed["kind"] == "mastery" and reviewed["progress"] == 0
    assert not reviewed["pending"] and reviewed["sources"][0]["name"] == "答案.md"


async def test_tutor_scope_anchors_to_readable_units_and_keeps_answer_keys_local(database_url):
    replies = [chunks({"delta": {"content": "OK"}, "finish_reason": "stop"}) for _ in range(2)]
    async with tutoring(database_url, replies) as (client, _, calls):
        created = await client.post("/api/spaces", json={"subject": "408", "chapter": "队列"})
        space = "/api/spaces/" + created.json()["id"]
        docs = space + "/documents"
        notes = await client.post(docs, json={
            "name": "a.md", "text": "# 队列\n入队操作\n\n扩容规则\n\n散列私密页",
        })
        hidden = docs + "/" + notes.json()["id"]
        assert (await client.patch(hidden, json={"excluded_pages": [3]})).status_code == 204
        await client.post(docs, json={"name": "b.md", "text": "# 队列\n散列表检索"})
        await client.post(docs, json={"name": "c.md", "text": "# 其他\n散列私密章节"})
        question = await client.post(docs, json={
            "name": "q001.md", "text": "---\ndoc_type: 题目\nquestion_id: secret-id\n---\n"
            "# 队列\n出队顺序？\n\n## 选项\nA. 先进先出\nB. 后进先出\n\n## 参考答案\nA\n私密解析",
        })
        assert (await client.patch(docs + "/" + question.json()["id"],
                                   json={"chapter": "队列", "topics": ["队列"], "excluded_pages": []})).status_code == 204
        unit = await preview(client, space, query="这一页说什么？", source_scope="unit")
        assert [item["page"] for item in unit["passages"]] == [1]
        assert "入队操作" in unit["passages"][0]["passage"]
        document = await preview(client, space, query="这份文件有哪些考点？", source_scope="document")
        assert [(p["document"], p["page"]) for p in document["passages"]] == [("a.md", 1), ("a.md", 2)]
        for inventory_query in ["一共上传了多少份文件？", "请列一下已上传的文件。", "我上传过 scan.png 吗？"]:
            inventory = await preview(client, space, query=inventory_query, source_scope="document")
            assert not inventory["passages"] and inventory["manifest"]["count"] == 4
        query = {"query": "散列", "source_scope": "workspace", "mode": "Research", "output_language": "en-US"}
        workspace = await preview(client, space, **query)
        assert workspace["passages"][0] == unit["passages"][0]
        assert any("散列表检索" in p["passage"] for p in workspace["passages"])
        assert "私密" not in str(workspace["passages"])
        assert "## Research question" in workspace["playbook"]
        reply = await send(client, space, workspace)
        assert reply[-1][0] == "done"
        assert workspace["playbook"] in calls[0][1]["messages"][0]["content"]
        assert "私密" not in str(calls)
        changed = query | {"context": reply[-1][1]["context"], "source_scope": "unit"}
        assert (await client.post(space + "/tutor/preview", json=changed)).status_code == 409
        state = (await client.get(space)).json()
        position = next(i for i, c in enumerate(state["cards"]) if c["citation"]["document"] == "q001.md")
        assert (await client.patch(space, json={"position": position})).status_code == 200
        data = await preview(client, space, query="这道题是什么？", source_scope="unit", mode="Explain")
        assert "B. 后进先出" in data["passages"][0]["passage"]
        assert (await send(client, space, data))[-1][0] == "done"
        assert "## 核心概念" in calls[1][1]["messages"][0]["content"]
        assert "B. 后进先出" in str(calls[1])
        search = await preview(client, space, query="出队顺序")
        assert "B. 后进先出" in str(search["passages"])
        for leak in ["secret-id", "doc_type", "参考答案", "私密解析"]:
            assert leak not in str(calls[1])
            assert leak not in str(search["passages"])


async def test_provider_specific_search_and_recovery_after_bad_input(database_url):
    calls = []

    async def provider(request):
        body = json.loads(request.content)
        if "stream" not in body:
            assert "web_search_options" not in body and "tools" not in body
            return Response(200, json={"choices": [{"message": {"content": "OK"}}]})
        calls.append((request.url.host, body))
        if len(calls) == 1:
            return Response(400)
        return chunks({"delta": {"content": "Answer"}, "finish_reason": "stop"})

    async with (
        AsyncClient(base_url="https://api.deepseek.com", transport=MockTransport(provider)) as first,
        AsyncClient(base_url="https://ark.cn-beijing.volces.com/api/v3", transport=MockTransport(provider)) as backup,
        workbench_client(database_url, llm=OpenAICompatibleLLM(first, "deepseek-flash", backups=[backup])) as client,
    ):
        space = "/api/spaces/" + (await client.get("/api/spaces")).json()[0]["id"]
        selected = {"provider": str(backup.base_url), "model": "doubao-seed-2-2-turbo-261215"}
        settings = {"main": "deepseek-flash", "task": "deepseek-flash", "backups": [selected]}
        assert (await client.put(space + "/middleware", json=settings)).status_code == 200
        assert (await send(client, space, await preview(client, space, web_search=True)))[-1][0] == "error"
        assert (await send(client, space, await preview(client, space)))[-1][0] == "done"
        assert calls[0][1]["tools"][-1] == {"type": "deepseek_web_search"}
        assert calls[1][1]["tools"] == calls[0][1]["tools"][:-1]
        for search in (True, False):
            review = await preview(client, space, model_role=selected, web_search=search)
            assert (await send(client, space, review))[-1][0] == "done"
            host, body = calls[-1]
            assert host == "ark.cn-beijing.volces.com"
            assert ("web_search_options" in body) == search
            assert body["max_completion_tokens"] == 4096 and "max_tokens" not in body
        assert all("prompt_cache_key" not in body for _, body in calls)
