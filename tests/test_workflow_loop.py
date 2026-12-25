import json

import pytest
from conftest import events, workbench_client
from fake_llm import DeterministicFakeLLM

from verafolio.sandbox import LocalDeterministicSandboxAdapter


class ScriptedModel(DeterministicFakeLLM):
    def __init__(self, replies):
        self.replies = iter(replies)
        self.calls = []

    async def stream(self, question, passages, model, manifest):
        self.calls.append((passages, manifest["playbook"]))
        reply = json.dumps(next(self.replies), ensure_ascii=False)
        yield reply[:10]
        yield reply[10:]


async def send(client, url, request):
    preview = await client.post(url + "/tutor/preview", json=request)
    preview.raise_for_status()
    body = {"token": preview.json()["token"], "confirm": True}
    frames = events(await client.post(url + "/tutor/stream", json=body))
    metrics = frames[-1][1]["metrics"]
    assert all(step["ms"] >= 0 for step in metrics["trace"])
    print(json.dumps(metrics, ensure_ascii=False))
    return frames, metrics


@pytest.mark.parametrize("keys,status,language", [
    ("B", "first_pass", "zh-CN"),
    ("B", "first_pass", "en-US"),
    ("AB", "repaired", "zh-CN"),
    ("AAA", "manual_review", "zh-CN"),
])
async def test_variant_sandbox_loop(database_url, keys, status, language):
    proposal = {
        "prompt": "首项为 7，公差为 3，第二项是多少？",
        "options": ["4", "10", "7", "13"],
        "script": "print(7 + 3)",
        "hints": ["先看公差。", "加一次公差。"],
        "explanation": "首项加公差。",
    }
    if language == "en-US":
        proposal["prompt"] = "The first term is 7 and the common difference is 3. What is the second term?"
    model = ScriptedModel([dict(proposal, answer=key) for key in keys])
    async with workbench_client(
        database_url, llm=model, sandbox=LocalDeterministicSandboxAdapter()
    ) as client:
        created = await client.post("/api/spaces", json={"subject": "数学", "chapter": "数列"})
        url = "/api/spaces/" + created.json()["id"]
        await client.post(url + "/documents", json={"name": "讲义", "text": "数列\n等差数列"})
        topic = (await client.get(url)).json()["cards"][0]["topic"]
        frames, metrics = await send(client, url, {"topic": topic, "output_language": language})
        if language == "en-US":
            assert "The first term is {first}" in model.calls[0][1]
        assert metrics["status"] == status
        assert metrics["retry_count"] == len(model.calls) - 1 == len(keys) - 1
        assert [s["node"] for s in metrics["trace"]] == [
            "retrieve_and_budget", "generate_candidate", "verify_and_audit",
        ] + ["repair_candidate", "verify_and_audit"] * (len(keys) - 1)
        for _, prompt in model.calls[1:]:
            assert "沙箱" in prompt and "计算结果与所选答案文本不一致" in prompt
        card = (await client.get(url)).json()["practice"]
        assert proposal["prompt"] not in str(frames) and "print(" not in str(frames)
        if status == "manual_review":
            assert card is None and frames[-1][0] == "error"
            assert frames[-1][1]["text"] == "待人工核验"
            assert all(event != "delta" for event, _ in frames)
        else:
            assert frames[-1][0] == "done"
            assert card["verification_status"] == "rule_verified"
            answer = {"practice_token": card["batch_token"], "response": "B"}
            assert (await client.patch(url, json=answer)).json()["practice"]["attempt"]["correct"]


async def test_excluded_page_and_invented_quote_are_repaired_before_delivery(database_url):
    def reply(text, number, quote):
        return {"answer": text, "citations": [{"id": number, "quote": quote}]}

    model = ScriptedModel([
        reply("排除页私密", 2, "排除页私密"),
        reply("伪造引文", 1, "并不存在"),
        reply("公差恒定 [1]", 1, "公差恒定"),
    ])
    async with workbench_client(database_url, llm=model) as client:
        created = await client.post("/api/spaces", json={"subject": "数学", "chapter": "数列"})
        url = "/api/spaces/" + created.json()["id"]
        doc = await client.post(url + "/documents", json={
            "name": "讲义", "text": "数列\n公差恒定\n\n公差排除页私密",
        })
        path = url + "/documents/" + doc.json()["id"]
        scope = {"chapter": "数列", "topics": [], "excluded_pages": [2]}
        assert (await client.patch(path, json=scope)).status_code == 204
        frames, metrics = await send(client, url, {"query": "公差", "mode": "Explain"})
        assert metrics["status"] == "repaired" and metrics["retry_count"] == 2
        assert len(metrics["retrieval"]["hit_ids"]) == 1
        assert "越界" in model.calls[1][1] and "逐字" in model.calls[2][1]
        assert "排除页私密" not in str(model.calls) + str(frames)
        assert "伪造引文" not in str(frames)
        assert frames[-1][0] == "done"
        assert [c["page"] for c in frames[-1][1]["citations"]] == [1]
        assert [d["text"] for e, d in frames if e == "delta"] == ["公差恒定 [1]"]


async def test_sparse_citations_and_code_indices(database_url):
    anchors = [{"id": 3, "quote": "队尾"}, {"id": 1, "quote": "队头"}]
    answer = "队头[1] `queue[0]` 和 `[9]`\n```python\n[42]\n```\n队尾 [3]"
    model = ScriptedModel([
        {"answer": "错误引用 FIFO[9]", "citations": anchors},
        {"answer": answer, "citations": anchors},
    ])
    async with workbench_client(database_url, llm=model) as client:
        created = await client.post("/api/spaces", json={"subject": "计算机", "chapter": "队列"})
        url = "/api/spaces/" + created.json()["id"]
        doc = {"name": "讲义", "text": "队列\n队列的队头\n\n队列的容量\n\n队列的队尾"}
        assert (await client.post(url + "/documents", json=doc)).status_code == 201
        frames, metrics = await send(client, url, {"query": "队列", "source_scope": "document"})
        assert metrics["status"] == "repaired" and metrics["retry_count"] == 1
        assert "编号越界" in model.calls[1][1] and "错误引用" not in str(frames)
        assert [d["text"] for e, d in frames if e == "delta"] == [answer]
        sources = frames[-1][1]["citations"]
        assert [(s["citation_id"], s["page"]) for s in sources] == [(3, 3), (1, 1)]


async def test_document_budget_matches_preview_and_blocks_dropped_page(database_url):
    model = ScriptedModel([
        "根据第 8 页，错误答复",
        {"answer": "等差数列", "citations": [{"id": 1, "quote": "等差数列"}]},
    ])
    async with workbench_client(database_url, llm=model) as client:
        created = await client.post("/api/spaces", json={"subject": "数学", "chapter": "数列"})
        url = "/api/spaces/" + created.json()["id"]
        pages = [f"等差数列第{i}段" + "公差" * 190 for i in range(1, 9)]
        doc = {"name": "讲义", "text": "数列\n" + "\n\n".join(pages)}
        assert (await client.post(url + "/documents", json=doc)).status_code == 201
        query = {"query": "等差数列", "source_scope": "document"}
        preview = (await client.post(url + "/tutor/preview", json=query)).json()
        frames, metrics = await send(client, url, query)
        budget = metrics["retrieval"]
        assert budget["tokens"] == preview["budget"]["materials"] <= budget["budget"]
        assert budget["dropped"] > 0 and budget["trimmed_tokens"] > 0
        assert model.calls[0][0] == [p["passage"] for p in preview["passages"]]
        assert "页码越界" in model.calls[1][1]
        assert "错误答复" not in str(frames) and metrics["status"] == "repaired"


async def test_reasoning_prefix_preserves_literal_tag_in_anchor(database_url):
    class Model(DeterministicFakeLLM):
        async def stream(self, *args):
            yield "private</thinking>"
            yield json.dumps({"answer": "结束标签 [1]", "citations": [{"id": 1, "quote": "</thinking>"}]})

    async with workbench_client(database_url, llm=Model()) as client:
        created = await client.post("/api/spaces", json={"subject": "计算机", "chapter": "标签"})
        url = "/api/spaces/" + created.json()["id"]
        doc = {"name": "讲义", "text": "标签\n结束标签 </thinking>"}
        assert (await client.post(url + "/documents", json=doc)).status_code == 201
        frames, metrics = await send(client, url, {"query": "结束标签", "source_scope": "document"})
        assert metrics["status"] == "first_pass"
        assert [d["text"] for e, d in frames if e == "delta"] == ["结束标签 [1]"]
