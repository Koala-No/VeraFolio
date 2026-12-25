import json
from contextlib import asynccontextmanager

import pytest
from conftest import events, workbench_client
from httpx import AsyncClient, MockTransport, Response

from verafolio.sandbox import LocalDeterministicSandboxAdapter
from verafolio.tutor import OpenAICompatibleLLM


SOURCE = "等差数列每一项都由前一项加上公差得到。"
ANSWER = {"answer": SOURCE, "citations": [{"id": "S1", "quote": SOURCE}]}
VARIANT = {
    "prompt": "首项为 7，公差为 3，第二项是多少？",
    "options": ["4", "10", "7", "13"],
    "answer": "B",
    "hints": ["先看公差。", "第二项是首项加一次公差。"],
    "explanation": "7 + 3 = 10。",
    "script": "print(7+3)",
}


@asynccontextmanager
async def tutoring(database_url, proposals, *, source=SOURCE):
    calls = []

    def provider(request):
        calls.append(json.loads(request.content)["messages"])
        proposal = proposals[len(calls) - 1]
        if callable(proposal):
            proposal = proposal(calls[-1])
        content = proposal if isinstance(proposal, str) else json.dumps(proposal, ensure_ascii=False)
        frame = json.dumps({"choices": [{"delta": {"content": content}}]})
        return Response(200, text=f"data: {frame}\n\ndata: [DONE]\n\n")

    async with (
        AsyncClient(base_url="https://model.test/", transport=MockTransport(provider)) as http,
        workbench_client(database_url, llm=OpenAICompatibleLLM(http, "study"),
                         sandbox=LocalDeterministicSandboxAdapter()) as client,
    ):
        space = (await client.post("/api/spaces", json={"subject": "数学", "chapter": "数列"})).json()
        url = "/api/spaces/" + space["id"]
        doc = await client.post(url + "/documents", json={"name": "讲义.md", "text": "# 数列\n" + source})
        assert doc.status_code == 201
        yield client, url, doc.json()["id"], calls


async def generate(client, url, question):
    preview = await client.post(url + "/tutor/preview", json=question)
    assert preview.status_code == 200
    body = {"token": preview.json()["token"], "confirm": True}
    frames = events(await client.post(url + "/tutor/stream", json=body))
    trace, = [data for event, data in frames if event == "workflow"]
    assert [step["node"] for step in trace["path"]] == [
        "retrieve_and_budget", "generate_candidate", "verify_and_audit",
    ] + ["repair_candidate", "verify_and_audit"] * trace["retries"]
    assert all(step["ms"] >= 0 for step in trace["path"])
    assert trace["status"] == ("passed" if frames[-1][0] == "done" else "needs_review")
    assert trace["first_pass"] is (trace["retries"] == 0)
    assert trace["repaired_pass"] is (trace["retries"] > 0 and frames[-1][0] == "done")
    return preview.json(), frames, trace


@pytest.mark.parametrize("success", [True, False])
async def test_sandbox_rejects_wrong_key_before_practice_is_saved(database_url, success):
    wrong = VARIANT | {"answer": "A", "explanation": "错误候选不可交付"}
    proposals = [wrong, VARIANT] if success else [wrong] * 3
    async with tutoring(database_url, proposals) as (client, url, doc, calls):
        topic = (await client.get(url)).json()["cards"][0]["topic"]
        preview, frames, trace = await generate(client, url, {"topic": topic})
        assert len(calls) == len(proposals) == trace["retries"] + 1
        assert "沙箱未确认" in calls[1][0]["content"]
        assert trace["path"][2]["error"] == "sandbox_failed"
        assert "错误候选" not in str(frames) + str(calls) and "print(" not in str(frames)
        assert not any(event == "delta" for event, _ in frames)
        practice = (await client.get(url)).json()["practice"]
        if success:
            assert frames[-1] == ("done", {"kind": "variant", "citations": preview["passages"]})
            assert preview["passages"][0]["document_id"] == doc
            assert practice["verification_status"] == "rule_verified"
        else:
            assert practice is None and trace["retries"] == 2
            assert frames[-1] == ("error", {"text": "待人工核验。", "status": "needs_review"})
            assert len([node for node in trace["path"] if node.get("error")]) == 3


async def test_out_of_scope_id_and_excluded_page_require_two_repairs(database_url):
    invalid = {"answer": "越界候选", "citations": [{"id": "S2", "quote": SOURCE}]}
    excluded = ANSWER | {"answer": "第 2 页的等差数列"}
    source = SOURCE + "\n\n等差数列公差排除私密"
    async with tutoring(database_url, [invalid, excluded, ANSWER], source=source) as (client, url, doc, calls):
        other = (await client.post("/api/spaces", json={"subject": "数学", "chapter": "数列"})).json()
        other_doc = {"name": "其他", "text": "数列\n等差数列公差外部私密"}
        await client.post("/api/spaces/" + other["id"] + "/documents", json=other_doc)
        assert (await client.patch(url + "/documents/" + doc, json={"excluded_pages": [2]})).status_code == 204
        preview, frames, trace = await generate(client, url, {"query": "公差", "mode": "Explain"})
        assert trace["retries"] == 2 and trace["retrieval"]["hit_ids"] == ["S1"]
        assert [s["error"] for s in trace["path"] if "error" in s] == ["citation_scope"] * 2
        assert all(preview["playbook"] in call[0]["content"] for call in calls)
        assert "私密" not in str(calls) + str(frames)
        assert "越界候选" not in str(frames) and "第 2 页" not in str(frames)
        assert frames[-1][1]["citations"] == [{**preview["passages"][0], "citation_id": "S1"}]
        assert [d["text"] for e, d in frames if e == "delta"] == [SOURCE]


async def test_fabricated_quote_and_unsupported_claim_never_reach_history(database_url):
    invented = ANSWER | {"citations": [{"id": "S1", "quote": "虚构引文"}]}
    unsupported = ANSWER | {"answer": "等差数列的公差一定是999。"}
    async with tutoring(database_url, [invented, unsupported, ANSWER]) as (client, url, _, calls):
        query = {"query": "公差"}
        _, frames, trace = await generate(client, url, query)
        assert [s["error"] for s in trace["path"] if "error" in s] == ["quote_mismatch", "unsupported"]
        next_turn = await client.post(url + "/tutor/preview", json=query | {"context": frames[-1][1]["context"]})
        assert next_turn.json()["history"][-1]["content"] == SOURCE
        assert "999" not in str(frames) + str(calls) and SOURCE not in str(trace)


async def test_truncated_anchor_matches_preview_and_first_pass(database_url):
    source = SOURCE + "公差" * 2600 + "末尾私密"
    async with tutoring(database_url, [ANSWER], source=source) as (client, url, _, calls):
        preview, frames, trace = await generate(client, url, {"query": "公差", "source_scope": "unit"})
        budget = trace["retrieval"]
        assert trace["first_pass"] and len(calls) == 1
        assert budget["used_tokens"] == preview["budget"]["materials"] <= budget["limit_tokens"]
        assert budget["clipped"] == 1 and budget["trimmed_tokens"] > 0
        assert "末尾私密" not in str(calls) + str(frames) + str(preview)
        assert json.loads(calls[0][-1]["content"])["passages"] == [preview["passages"][0]["passage"]]


async def test_contradiction_exhaustion_delivers_only_review_status(database_url):
    contradiction = ANSWER | {"answer": "等差数列每一项都不是由前一项加上公差得到。"}
    async with tutoring(database_url, [contradiction] * 3) as (client, url, _, calls):
        _, frames, trace = await generate(client, url, {"query": "公差"})
        assert trace["error"] == "unsupported" and len(calls) == 3
        assert [e for e, _ in frames if e != "progress"] == ["workflow", "error"]
        assert frames[-1][1]["status"] == "needs_review"
        assert "都不是" not in str(frames) + str(calls) and SOURCE not in str(frames)


async def test_signed_values_require_repair_before_delivery(database_url):
    source = "公差为 3。"
    correct = {"answer": source, "citations": [{"id": "S1", "quote": source}]}
    proposals = [correct | {"answer": f"公差为 {sign}3。"} for sign in ("-", "−")]
    async with tutoring(database_url, [*proposals, correct], source=source) as (client, url, _, _):
        _, frames, trace = await generate(client, url, {"query": "公差", "source_scope": "unit"})
        assert [s["error"] for s in trace["path"] if "error" in s] == ["unsupported"] * 2
        assert [data["text"] for event, data in frames if event == "delta"] == [source]


async def test_sparse_citations_match_individual_claims_after_reasoning(database_url):
    positive = "A queue follows FIFO order."
    negative = "A stack does not follow FIFO order."
    source = positive + "\n\nUnrelated material.\n\n" + negative
    answer = "The queue follows FIFO order. The stack does not follow FIFO order."
    reply = {"answer": answer, "citations": [{"id": "S3", "quote": negative}, {"id": "S1", "quote": positive}]}
    async with tutoring(database_url, ["scratch</thinking>" + json.dumps(reply)], source=source) as session:
        client, url, _, calls = session
        question = {"query": "概括", "source_scope": "document"}
        preview, frames, trace = await generate(client, url, question)
        assert trace["first_pass"] and len(calls) == 1
        assert [data["text"] for event, data in frames if event == "delta"] == [answer]
        done = frames[-1][1]
        assert done["citations"] == [
            {**preview["passages"][index - 1], "citation_id": f"S{index}"} for index in (3, 1)
        ]
        history = await client.post(url + "/tutor/preview", json=question | {"context": done["context"]})
        assert history.json()["history"][-1]["content"] == answer
        assert "scratch" not in str(frames)


async def test_code_indices_pass_but_inline_citation_markers_do_not(database_url):
    source = "buffer[1] holds the next element.\n`queue[0]`\n```\nqueue[0]\n```"
    reply = {"answer": source, "citations": [{"id": "S1", "quote": source}]}
    invalid = reply | {"answer": "buffer[1] holds the next element. [99]"}
    async with tutoring(database_url, [invalid, reply], source=source) as (client, url, _, _):
        _, frames, trace = await generate(client, url, {"query": "buffer", "source_scope": "unit"})
        assert trace["path"][2]["error"] == "citation_scope" and trace["retries"] == 1
        assert [data["text"] for event, data in frames if event == "delta"] == [source]


async def test_long_markdown_quotation_is_bounded_before_consent(database_url):
    source = "队列遵循先进先出。" * 300 + "未授权尾部"

    def quote(messages):
        passage, = json.loads(messages[-1]["content"])["passages"]
        return VARIANT | {
            "prompt": "Which option matches the source passage exactly?",
            "options": ["other", passage, "none", "missing"], "script": None,
        }

    async with tutoring(database_url, [quote], source=source) as (client, url, _, calls):
        topic = (await client.get(url)).json()["cards"][0]["topic"]
        preview, frames, trace = await generate(client, url, {"topic": topic, "output_language": "en-US"})
        assert trace["first_pass"] and trace["retrieval"]["clipped"] == 1
        assert "未授权尾部" not in str(preview) + str(calls) + str(frames)
        card = (await client.get(url)).json()["practice"]
        assert card["verification_status"] == "unverified"
        assert card["options"][1] == preview["passages"][0]["passage"]
        assert len(card["options"][1]) == 2048


async def test_english_variant_requires_the_stem_derived_expression(database_url):
    question = VARIANT | {"prompt": "The first term is 7 and the common difference is 3. What is the second term?"}
    wrong = question | {"script": "print(10)"}
    async with tutoring(database_url, [wrong, question], source="An arithmetic sequence.") as (client, url, _, _):
        topic = (await client.get(url)).json()["cards"][0]["topic"]
        preview, frames, trace = await generate(client, url, {"topic": topic, "output_language": "en-US"})
        assert question["prompt"] in preview["playbook"].format(first=7, step=3)
        assert trace["path"][2]["error"] == "script_mismatch" and trace["repaired_pass"]
        assert frames[-1][0] == "done"
        card = (await client.get(url)).json()["practice"]
        assert card["prompt"] == question["prompt"] and card["verification_status"] == "rule_verified"
