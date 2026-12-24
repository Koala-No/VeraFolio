import io
import json
import sqlite3
import zipfile

import httpx

from conftest import workbench_client
from verafolio.sandbox import LocalDeterministicSandboxAdapter


async def test_generated_quiz_and_summary_skip_raw_markup_without_moving_citations(client):
    space = (await client.post("/api/spaces", json={"subject": "Systems", "chapter": "Recovery"})).json()
    root = "/api/spaces/" + space["id"]
    raw = "<style>\n.panel { color: blue }\n</style>\n<svg><title>Chart</title></svg>"
    sentence, formula = "备份应保存在异地。", "公式 $0 < x < 5$。"
    widget = "```verafolio-html\n<style>p{color:red}</style><button>Reset</button>\n```"
    body = ("# 🧭 Recovery\r\n<ScRiPt type='module'>\r\nconst hidden = 19\r\n</script>\r\n"
            "<svg><title>Hidden 3</title></svg>" + sentence + "<style>.bad{}</style>" + formula + "\r\n" + widget)
    doc = (await client.post(root + "/documents", json={"name": "Guide.md", "text": raw + "\f" + body})).json()
    path = root + "/documents/" + doc["id"]
    scope = {"chapter": "Recovery", "topics": ["Guide"]}
    request = {"chapters": ["Recovery"], "topics": ["Guide"], "count": 1}
    assert (await client.patch(path, json=scope | {"excluded_pages": [2]})).is_success
    empty = await client.patch(root, json={"generate_quiz": request})
    assert empty.status_code == 409 and "只有 0 道题" in empty.text
    assert (await client.patch(path, json=scope | {"excluded_pages": []})).is_success
    study = root + "/study"
    outline = (await client.get(study)).json()["outline"]
    first, second = (await client.put(study, json={"outline": outline})).json()["sections"]
    assert first["blocks"] == []
    assert second["citation"]["page_text"] == body
    assert second["blocks"] == [
        {"kind": kind, "start": body.index(text), "text": text}
        for kind, text in [("excerpt", sentence), ("formula", formula), ("widget", widget)]
    ]
    quote = dict(document_id=doc["id"], unit_index=2, fingerprint=second["fingerprint"], quote=sentence)
    episode = await client.post(study + "/podcast", json={"language": "en-US", "quotes": [quote]})
    line = episode.json()[1]
    assert line["text"] == line["citation"]["passage"] == sentence and line["start"] == body.index(sentence)
    quiz = (await client.patch(root, json={"generate_quiz": request | {"count": 2}})).json()
    grade = await client.post(root + "/submissions", json=dict(quiz["draft"], sheet="√,√", confirm_submission=True))
    assert [f["citation"]["passage"] for f in grade.json()["feedback"]] == [sentence[:-1], formula[:-1]]


async def test_generated_quiz_uses_an_exact_sentence_and_preserves_language_and_units(client):
    space = (await client.post("/api/spaces", json={"subject": "数学", "chapter": "图示"})).json()
    url = "/api/spaces/" + space["id"]
    sentence = "每段最多显示 8 个图示，每个图示的内容最多 16,384 个字符"
    note = "每次测量的距离是 1,250.75 km，返回距离也是 1,250.75 km"
    content = ("# 交互图示\n\n在讲义或辅导回答中用以下代码块嵌入图示。" + sentence +
               "。\n~~~py\n9 + 8 = 17\n~~~\n```verafolio-html\n<input value='3'>\n```\n" +
               note + "。\n\n## 只有标题")
    doc = (await client.post(url + "/documents", json={"name": "讲义.md", "text": content})).json()
    scope = dict(chapter="图示", topics=["数量"], excluded_pages=[])
    assert (await client.patch(url + "/documents/" + doc["id"], json=scope)).is_success
    request = {"chapters": ["图示"], "topics": ["数量"], "count": 3}
    assert (await client.patch(url, json={"generate_quiz": request | {"count": 4}})).status_code == 409
    quiz = (await client.patch(url, json={"generate_quiz": request})).json()
    first, repeated, prose = quiz["questions"]
    assert first["prompt"] in [f"按原文，「每段最多显示 ____ 个图示」的空格应填「{n}」吗？" for n in ("8", "16,384")]
    assert repeated["prompt"] == "按原文，「每次测量的距离是 ____ km」的空格应填「1,250.76」吗？"
    assert "讲义" in prose["prompt"] and "图示" in prose["prompt"]
    assert all(item["options"] == ["√", "×"] and item["verification_status"] == "unverified"
               for item in quiz["questions"])
    batch = dict(quiz["draft"], sheet="√,×,√", confirm_submission=True)
    result = (await client.post(url + "/submissions", json=batch)).json()
    a, b, c = result["feedback"]
    assert a["answer"] == ("√" if "「8」" in first["prompt"] else "×")
    assert [a["answer"], b["answer"], c["answer"]] == ["√", "×", "×"]
    assert "与原文不符吗" in prose["prompt"]
    assert [f["citation"]["passage"] for f in [a, b, c]] == [sentence, note, "在讲义或辅导回答中用以下代码块嵌入图示"]
    assert result["summary"]["counts"] == {"unverified": 3}
    english = request | {"output_language": "en-US", "count": 1}
    [item] = (await client.patch(url, json={"generate_quiz": english})).json()["questions"]
    assert item["id"] != first["id"] and "每段最多显示 ____ 个图示" in item["prompt"]
    assert item["prompt"].startswith("According to the source,")


async def test_generated_quiz_reuses_an_unverified_bank_item_without_quizzing_the_metadata_or_key(client):
    space = (await client.post("/api/spaces", json={"subject": "算术", "chapter": "加法"})).json()
    root = "/api/spaces/" + space["id"]
    body = ("---\ndoc_type: 题目\nquestion_id: demo-1\n---\n# 加法\n\n## 题目\n两颗糖加一颗等于几颗？"
            "\n\n## 选项\n- **A.** 一\n- **B.** 二\n- **C.** 三\n- **D.** 四\n\n## 参考答案\nC")
    doc = (await client.post(root + "/documents", json={"name": "q001.md", "text": body})).json()
    assert doc["page_count"] == 1
    scope = {"chapter": "加法", "topics": ["合计"], "excluded_pages": []}
    assert (await client.patch(root + "/documents/" + doc["id"], json=scope)).is_success
    request = {"chapters": ["加法"], "topics": ["合计"], "count": 2}
    assert (await client.patch(root, json={"generate_quiz": request})).status_code == 409
    quiz = (await client.patch(root, json={"generate_quiz": request | {"count": 1}})).json()
    item, = quiz["questions"]
    assert item["id"] == doc["id"] + ":bank"
    assert item["verification_status"] == "unverified" and "answer" not in item
    assert item["prompt"] == "两颗糖加一颗等于几颗？" and item["options"] == ["一", "二", "三", "四"]
    batch = dict(quiz["draft"], sheet="C", confirm_submission=True)
    review = (await client.post(root + "/submissions", json=batch)).json()
    assert review["summary"]["counts"] == {"unverified": 1}
    assert review["feedback"][0]["answer"] == "C"


async def test_generated_quiz_checks_scope_and_sandbox_before_any_grading(client):
    space = (await client.post("/api/spaces", json={"subject": "Math", "chapter": "Arithmetic"})).json()
    url = "/api/spaces/" + space["id"]
    text = "2 + 3 = 5。3 * 4 = 11。Addition combines 2 quantities.\n\n5 + 2 = 7。"
    source = (await client.post(url + "/documents", json={"name": "Examples", "text": text})).json()
    scope = {"chapter": "Arithmetic", "topics": ["Numbers"], "excluded_pages": [2]}
    await client.patch(url + "/documents/" + source["id"], json=scope)
    request = {"chapters": ["Arithmetic"], "topics": ["Numbers"], "count": 3}
    for change in [{"topics": ["Other"]}, {"chapters": ["Other"]}, {"count": 4}]:
        assert (await client.patch(url, json={"generate_quiz": request | change})).status_code == 409
    quiz = (await client.patch(url, json={"generate_quiz": request})).json()
    items = quiz["questions"]
    assert [q["prompt"] for q in items[:2]] == ["2 + 3 = ?", "3 * 4 = ?"]
    assert [q["verification_status"] for q in items] == ["rule_verified", "unverified", "unverified"]
    assert all("answer" not in q and "citation" not in q for q in items)
    assert "5 + 2" not in str(items)
    assert (await client.patch(url, json={"generate_quiz": request})).status_code == 409
    correct = "ABCD"[items[0]["options"].index("5")]
    batch = dict(quiz["draft"], sheet=f"{correct},A,√", confirm_submission=True)
    result = (await client.post(url + "/submissions", json=batch)).json()
    assert result["summary"]["mastery"] == {"Numbers": "verified_once"}
    assert result["summary"]["counts"] == {"right": 1, "unverified": 2}
    assert result["summary"]["mistakes"] == {}
    assert [a["correct"] for a in result["attempts"]] == [True, None, None]
    assert [a["correct"] for a in result["feedback"]] == [True, None, None]
    assert (await client.get(url)).json()["result"] == result


async def test_arithmetic_quiz_keeps_history_only_for_unchanged_source_pages(database_url):
    url = "https://github.com/owner/arithmetic"
    link = dict(url=url, approved=url)
    revision = "a"

    def github(request):
        if "/trees/" in request.url.path:
            tree = [dict(path="guide.md", type="blob", sha=revision * 40)]
            return httpx.Response(200, json=dict(tree=tree, truncated=False))
        note = "Original note" if revision == "a" else "Revised note"
        return httpx.Response(200, text="1 + 2 = 3\n\n2 + 2 = 4\n" + note)

    async with workbench_client(database_url, sandbox=LocalDeterministicSandboxAdapter(),
                                public_transport=httpx.MockTransport(github)) as http:
        space = (await http.post("/api/spaces", json=dict(subject="Math", chapter="Arithmetic"))).json()
        root = "/api/spaces/" + space["id"]
        assert (await http.post(root + "/sources", json=link)).is_success
        doc, = (await http.get(root + "/documents")).json()
        scope = dict(chapter="Arithmetic", topics=["Numbers"], excluded_pages=[])
        assert (await http.patch(root + "/documents/" + doc["id"], json=scope)).is_success

        async def practice():
            request = dict(chapters=["Arithmetic"], topics=["Numbers"], count=2)
            quiz = (await http.patch(root, json={"generate_quiz": request})).json()
            first, second = quiz["questions"]
            sheet = ",".join("ABCD"[q["options"].index(n)] for q, n in [(first, "3"), (second, "4")])
            batch = dict(quiz["draft"], sheet=sheet, confirm_submission=True)
            result = (await http.post(root + "/submissions", json=batch)).json()
            assert [f["answer"] for f in result["feedback"]] == sheet.split(",")
            assert result["summary"]["counts"] == {"right": 2}
            return first, second, result

        first, second, before = await practice()
        revision = "b"
        assert (await http.post(root + "/sources", json=link)).is_success
        retained, updated, after = await practice()
        assert first == retained
        assert second["options"] == updated["options"]
        assert "Original note" in before["feedback"][1]["citation"]["page_text"]
        assert "Revised note" in after["feedback"][1]["citation"]["page_text"]
        assert [r["attempt"] for r in after["previous"]] == [before["attempts"][0]]
        assert second["id"] != updated["id"]


async def test_deck_uses_current_summaries_selections_and_cited_mistakes(client):
    space = (await client.post("/api/spaces", json={"subject": "Math", "chapter": "Numbers"})).json()
    url = "/api/spaces/" + space["id"]
    text = r"定义：偶数是二的倍数。公式 \(x=2n\)。2 + 3 = 5。"
    doc = (await client.post(url + "/documents", json={"name": "Notes", "text": text})).json()
    path = url + "/documents/" + doc["id"]
    await client.patch(path, json={"chapter": "Numbers", "topics": ["Sum"], "excluded_pages": []})
    study = url + "/study"
    [unit] = (await client.get(study)).json()["outline"]
    await client.put(study, json={"outline": [unit]})
    unit.pop("title")
    anchor = dict(unit, field="source", quote="偶数", start=3)
    await client.post(study + "/selection", json={"anchor": anchor, "flashcard": True})
    scope = {"chapters": ["Numbers"], "topics": ["Sum"], "count": 3}
    quiz = (await client.patch(url, json={"generate_quiz": scope})).json()
    assert (await client.get(study + "/deck")).status_code == 409
    choice = "ABCD"[quiz["questions"][-1]["options"].index("5")]
    batch = dict(quiz["draft"], sheet=f"√,×,{choice}?", confirm_submission=True)
    assert (await client.post(url + "/submissions", json=batch)).status_code == 200
    deck = (await client.get(study + "/deck")).json()
    assert [item["track"] for item in deck] == ["definition", "formula", "selection", "mistake"]
    assert deck[1]["back"] == r"公式 \(x=2n\)。"
    assert deck[2]["back"] == "偶数"
    assert deck[3]["citation"]["passage"] == "2 + 3 = 5"
    assert all(item["citation"]["document_id"] == doc["id"] for item in deck)
    changes = [{"guid": note["guid"], "front": note["front"], "back": note["back"]} for note in deck]
    changes[0]["front"] = "Recall <script>"

    async def export():
        package = await client.post(study + "/deck.apkg", json=changes)
        assert package.status_code == 200
        with zipfile.ZipFile(io.BytesIO(package.content)) as archive:
            assert json.loads(archive.read("media")) == {}
            db = sqlite3.connect(":memory:")
            db.deserialize(archive.read("collection.anki21"))
        assert db.execute("PRAGMA integrity_check").fetchone() == ("ok",)
        assert db.execute("SELECT count(*) FROM cards JOIN notes ON cards.nid=notes.id").fetchone() == (4,)
        models = json.loads(db.execute("SELECT models FROM col").fetchone()[0])
        assert {m["type"] for m in models.values()} == {0, 1}
        assert {m["name"] for m in models.values()} == {"VeraFolio Q&A", "VeraFolio Cloze"}
        decks = json.loads(db.execute("SELECT decks FROM col").fetchone()[0])
        assert "VeraFolio::Math · Numbers" in {d["name"] for d in decks.values()}
        rows = db.execute("SELECT guid,flds FROM notes ORDER BY id").fetchall()
        db.close()
        return dict(rows)

    notes = await export()
    assert "Recall &lt;script&gt;" in notes[changes[0]["guid"]]
    assert r"{{c1::公式 \(x=2n\)。}}" in notes[changes[1]["guid"]]
    assert "Notes" in notes[changes[-1]["guid"]] and "2 + 3 = 5" in notes[changes[-1]["guid"]]
    changes[0]["front"] = "Updated prompt"
    other = await export()
    assert other.keys() == notes.keys() and "Updated prompt" in other[changes[0]["guid"]]
    await client.patch(path, json={"excluded_pages": [1]})
    assert (await client.post(study + "/deck.apkg", json=changes)).status_code == 409
    assert (await client.get(study + "/deck")).json() == []


async def test_generated_quiz_uses_only_the_selected_mind_map_node(client):
    space = (await client.post("/api/spaces", json={"subject": "Science", "chapter": "Ocean"})).json()
    url = "/api/spaces/" + space["id"]
    nodes = b'<map><node TEXT="Ocean"><node TEXT="Tides"/><node TEXT="Waves"/></node></map>'
    doc = (await client.post(url + "/documents/pdf", files={"file": ("ocean.mm", nodes)})).json()
    request = {"generate_quiz": {"chapters": ["Ocean"], "topics": ["Ocean / Waves"], "count": 1}}
    quiz = (await client.patch(url, json=request)).json()
    assert quiz["quiz_topics"] == {}
    batch = dict(quiz["draft"], sheet="√", confirm_submission=True)
    result = (await client.post(url + "/submissions", json=batch)).json()
    citation = result["feedback"][0]["citation"]
    assert (citation["page"], citation["page_text"]) == (3, "Ocean / Waves")
    assert (await client.patch(url + "/documents/" + doc["id"], json={"excluded_pages": [3]})).is_success
    assert (await client.get(url)).json()["quiz_topics"] == {"Ocean": ["Ocean", "Ocean / Tides"]}
    assert (await client.patch(url, json=request)).status_code == 409
