import base64
import hashlib
import re
import zlib
from contextlib import closing
from dataclasses import dataclass, field
from io import BytesIO
from pathlib import PurePath
from threading import Lock
from typing import NotRequired, TypedDict
from urllib.parse import unquote, urljoin, urlsplit
from xml.etree import ElementTree as ET
from zipfile import BadZipFile, ZipFile

import pymupdf
from docx import Document
from docx.oxml.ns import qn
from openpyxl import load_workbook
from PIL import Image
from pptx import Presentation
from pydantic import TypeAdapter

from .vectors import InvalidMaterial

# PyMuPDF must never touch two documents concurrently in one process.
_pdf_lock = Lock()
MARKDOWN_HEADING = re.compile(r"^ {0,3}#{1,6}[ \t]+(?=\S)")


@dataclass
class Unit:
    label: str
    text: str = ""
    images: list[bytes] = field(default_factory=list)
    branch: bool = False


def _pdf(content):
    try:
        with _pdf_lock, pymupdf.open(stream=content, filetype="pdf") as pdf:
            if not pdf.is_pdf or pdf.needs_pass:
                raise InvalidMaterial("请上传未加密的 PDF")
            headings = {}
            path = []
            for level, title, number in pdf.get_toc():
                if 1 <= number <= len(pdf):
                    path = path[:level-1] + [title.strip().replace("\x00", "")[:100]]
                    headings[number] = " / ".join(path)[-320:]
            title = ""
            labels = []
            for number in range(1, len(pdf) + 1):
                if number in headings:
                    title = headings[number]
                labels.append(f"Page {number}" + (" · " + title if title else ""))
            return [
                Unit(
                    labels[page.number],
                    page.get_text().replace("\x00", "").strip(),
                    [
                        block["image"]
                        for block in page.get_text("dict", flags=pymupdf.TEXT_PRESERVE_IMAGES)[
                            "blocks"
                        ]
                        if block["type"] == 1
                    ],
                )
                for page in pdf
            ]
    except RuntimeError:
        raise InvalidMaterial("无法打开 PDF，请检查文件或粘贴文字") from None


def page_image(data, number):
    try:
        with _pdf_lock, pymupdf.open(stream=data, filetype="pdf") as pdf:
            page = pdf[number - 1]
            if not 0 < page.rect.width * page.rect.height <= 1_500_000 or max(page.rect) > 4000:
                return None
            png = page.get_pixmap().tobytes()
            if len(png) <= 1_000_000:
                return "data:image/png;base64," + base64.b64encode(png).decode()
    except (RuntimeError, ValueError, IndexError):
        return None


def pdf_crop(content: bytes, number: int, digest: str):
    with _pdf_lock, pymupdf.open(stream=content, filetype="pdf") as pdf:
        page = pdf[number - 1]
        for block in page.get_text("dict", flags=pymupdf.TEXT_PRESERVE_IMAGES)["blocks"]:
            if block["type"] != 1:
                continue
            _, figures = extract_figures([Unit("", images=[block["image"]])])
            if digest not in figures:
                continue
            clip = pymupdf.Rect(block["bbox"]) * page.rotation_matrix & page.rect
            if clip.is_empty:
                break
            width, height = page.rect.width, page.rect.height
            box = [clip.x0 / width, clip.y0 / height, clip.x1 / width, clip.y1 / height]
            if clip == page.rect:
                return None
            region = pymupdf.Rect(box) * pymupdf.Matrix(width, height)
            scale = min(4096 / max(region.width, region.height), 2048 / min(region.width, region.height))
            image = page.get_pixmap(matrix=pymupdf.Matrix(scale, scale), clip=region)
            src = base64.b64encode(image.tobytes("png")).decode()
            return {"box": box, "src": f"data:image/png;base64,{src}"}
    raise InvalidMaterial("无法定位插图，请重新导入。")


def _docx(stream):
    doc = Document(stream)
    pages = [Unit("Page 1")]
    for element in doc.element.body.iter():
        page = pages[-1]
        if element.tag == qn("w:p"):
            page.text += "\n"
        elif element.tag == qn("w:t") and element.text:
            page.text += element.text
        elif element.tag == qn("w:tab"):
            page.text += "\t"
        elif element.tag == qn("a:blip") and (rid := element.get(qn("r:embed"))):
            page.images.append(doc.part.related_parts[rid].blob)
        elif element.tag == "{urn:schemas-microsoft-com:vml}imagedata":
            page.images.append(doc.part.related_parts[element.attrib[qn("r:id")]].blob)
        elif element.tag in (qn("w:br"), qn("w:lastRenderedPageBreak"), qn("w:pageBreakBefore")):
            if element.tag == qn("w:br") and element.get(qn("w:type")) != "page":
                page.text += "\n"
            elif element.tag == qn("w:br") or page.text.strip() or page.images:
                pages.append(Unit(f"Page {len(pages) + 1}"))
    return pages


def _pptx(stream):
    return [
        Unit(
            f"Slide {n}",
            "\n".join(
                "".join(t.text for t in para.iter(qn("a:t")) if t.text)
                for para in slide.element.iter(qn("a:p"))
            ),
            [
                slide.part.related_part(rid).blob
                for element in slide.element.iter(qn("a:blip"))
                if (rid := element.get(qn("r:embed")))
            ],
        )
        for n, slide in enumerate(Presentation(stream).slides, 1)
    ]


def _xlsx(stream):
    with closing(load_workbook(stream, read_only=True, data_only=True, keep_links=False)) as book:
        return [
            Unit(
                f"Sheet {sheet.title}",
                "\n".join(
                    "\t".join(str(cell) for cell in row if cell is not None) for row in sheet.values
                ),
            )
            for sheet in book.worksheets
        ]


def _xml(data):
    if b"<!ENTITY" in data.upper() or b"\x00" in data:
        raise InvalidMaterial("请另存为不含自定义实体的 UTF-8 XML 后重试")
    return ET.fromstring(data)


def _epub(archive):
    container = _xml(archive.read("META-INF/container.xml"))
    path = container.findall(".//{*}rootfile")[0].attrib["full-path"]
    package = _xml(archive.read(path))
    manifest = {
        item.attrib["id"]: item.attrib["href"] for item in package.findall("{*}manifest/{*}item")
    }
    chapters = []
    for ref in package.findall("{*}spine/{*}itemref"):
        target = urlsplit(urljoin(path, manifest[ref.attrib["idref"]]))
        if target.scheme or target.netloc:
            raise InvalidMaterial("请将 EPUB 章节打包到文件内")
        chapter = _xml(archive.read(unquote(target.path).lstrip("/")))
        body = chapter.findall("{*}body")[0]
        lines = [" ".join("".join(child.itertext()).split()) for child in body]
        text = "\n".join(lines) if lines else "".join(body.itertext())
        chapters.append(Unit(f"Chapter {len(chapters) + 1}", text))
    return chapters


class _Topic(TypedDict):
    title: str
    children: NotRequired[dict[str, list["_Topic"]]]


class _Sheet(TypedDict):
    rootTopic: _Topic


def _nodes(roots):
    units = []
    stack = [(root, "") for root in reversed(roots)]
    while stack:
        node, prefix = stack.pop()
        if isinstance(node, dict):
            title = node["title"]
            children = []
            if "children" in node:
                for group in node["children"].values():
                    children.extend(group)
        elif node.tag == "node":
            title = node.attrib["TEXT"]
            children = node.findall("node")
        elif node.tag == "outline":
            title = node.attrib["text"] if "text" in node.attrib else node.attrib["title"]
            children = node.findall("outline")
        else:
            title = node.findtext("{*}title")
            children = node.findall("{*}children/{*}topics/{*}topic")
        if not isinstance(title, str) or not title.strip():
            raise InvalidMaterial("请为思维导图节点填写标题后重试")
        path = prefix + " ".join(title.split())
        units.append(Unit(f"Node {len(units) + 1}", path, branch=True))
        stack.extend((child, path + " / ") for child in reversed(children))
    return units


def _xmind(archive):
    if "content.json" in archive.namelist():
        sheets = TypeAdapter(list[_Sheet]).validate_json(archive.read("content.json"))
        return _nodes([sheet["rootTopic"] for sheet in sheets])
    root = _xml(archive.read("content.xml"))
    return _nodes(root.findall("{*}sheet/{*}topic"))


FRONT_MATTER = re.compile(r"^\ufeff?---[ \t]*\r?\n(?=[^\r\n]+:)[\s\S]+?\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)\s*")
ANSWER_HEADING = re.compile(
    r"^ {0,3}(?:#{1,6}[ \t]+(?:参考答案|官方答案|答案|解析|解答|answer(?: key)?|solution)(?=[ \t：:]|\r?$)"
    r"|<details\b|(?:\*\*)?(?:(?:参考|官方)?答案|解析|解答|answer(?: key)?|solution)(?:\*\*)?[ \t]*[：:])",
    re.M | re.I,
)


def question_page(text: str) -> tuple[str, list[str], str] | None:
    header = FRONT_MATTER.match(text)
    if not header or not re.search(
        r"""^(?:doc_type:[ \t]*["']?(?:题目|question)["']?[ \t]*\r?$|question_id:[ \t]*\S)""",
        header[0], re.I | re.M,
    ):
        return None
    body = text[header.end():].replace("\r\n", "\n")
    contents = ANSWER_HEADING.split(body, maxsplit=1)[0]
    stem = re.sub(r"^# [^\n]*\n", "", contents)
    stem = re.sub(r"^#{2,6}[ \t]+(?:题目|题干|question)[ \t]*$", "", stem, flags=re.M | re.I)
    parts = re.split(r"^#{1,6}[ \t]+(?:选项|备选项|choices|options)[ \t]*$", stem, flags=re.M | re.I)
    choices: list[str] = []
    if len(parts) == 2:
        lines = re.sub(r"^[ \t]*(?:[-*+][ \t]+)?", "", parts[1].strip(), flags=re.M)
        for line in re.split(r"\n|[ \t]+(?=(?:\*\*)?[B-D](?:\*\*)?[.、．:：)）])", lines):
            if not line.strip():
                continue
            choice = re.match(r"^(?:\*\*)?([A-D])(?:\*\*)?[.、．:：)）](?:\*\*)?\s*(.+)$", line)
            if not choice or len(choices) >= 4 or choice[1] != "ABCD"[len(choices)]:
                choices.clear()
                break
            choices.append(choice[2].strip())
    key = re.match(
        r"^ {0,3}(?:#{1,6}[ \t]+)?(?:\*\*)?(?:(?:参考|官方)?答案|answer(?: key)?)(?:\*\*)?[ \t]*[：:]?\s*"
        r"(?:\*\*)?([A-D])(?:\*\*)?[ \t]*$", body[len(contents):], re.M | re.I,
    )
    suspended = re.search(
        r"""^(?:原始校验:[ \t]*["']?待核|待核项:(?![ \t]*(?:\[\]|false|否)[ \t]*\r?$))""",
        header[0], re.M | re.I,
    )
    return parts[0].strip(), choices, key[1].upper() if key and not suspended else ""


def _text_pages(content: str, markdown: bool):
    metadata = FRONT_MATTER.match(content) if markdown else None
    if metadata and question_page(content) is not None:
        yield content.strip()
        return
    start = paragraph = 0
    fence = ""
    equation = ""
    for boundary in re.finditer(r"\f|\r?\n[ \t]*\r?\n|\Z", content):
        previous, paragraph = paragraph, boundary.end()
        if markdown and boundary[0].endswith("\n"):
            if metadata and boundary.start() < metadata.end():
                continue
            lines = content[previous : boundary.start()].split("\n")
            for line in lines:
                if equation:
                    if line.rstrip().endswith(equation):
                        equation = ""
                elif not fence and line.strip() in ("$$", r"\["):
                    equation = "$$" if line.strip() == "$$" else r"\]"
                elif marker := re.match(r" {0,3}(`{3,}|~{3,})(.*)", line):
                    if not fence:
                        fence = marker[1]
                    elif marker[1].startswith(fence) and not marker[2].strip():
                        fence = ""
            if fence or equation or all(not line.strip() or MARKDOWN_HEADING.match(line) for line in lines):
                continue
        fence = equation = ""
        if body := content[start : boundary.start()].strip():
            yield body
        start = paragraph


def _plain_text(content: bytes) -> str:
    if content.startswith((b"\xff\xfe", b"\xfe\xff")):
        encodings = ("utf-16",)
    elif content.startswith(b"\xef\xbb\xbf"):
        encodings = ("utf-8-sig",)
    else:
        encodings = ("utf-8", "gb18030")
    for encoding in encodings:
        try:
            text = content.decode(encoding)
        except UnicodeDecodeError:
            continue
        if not text.strip() or re.search(r"[\x00-\x08\x0b\x0e-\x1f\x7f-\x9f]|^%PDF-", text):
            break
        return text
    raise InvalidMaterial("请提供有效的 TXT 纯文本，支持 UTF-8、带 BOM 的 UTF-16 和 GB18030。")


def parse(name: str, content: str | bytes) -> list[Unit]:
    extension = PurePath(name).suffix.lower()
    if isinstance(content, bytes) and extension == ".txt":
        content = _plain_text(content)
    if isinstance(content, bytes) and extension == ".md":
        try:
            content = content.decode("utf-8-sig")
        except UnicodeDecodeError:
            raise InvalidMaterial("请将 Markdown 文件另存为 UTF-8 后重试") from None
    if isinstance(content, str):
        pages = _text_pages(content, extension == ".md")
        units = [Unit(f"Page {n}", body) for n, body in enumerate(pages, 1)]
    elif extension == ".pdf" or (not extension and content.startswith(b"%PDF")):
        units = _pdf(content)
    elif extension in (".png", ".jpg", ".jpeg", ".webp"):
        units = [Unit("Page 1", images=[content])]
    elif extension in (".mm", ".opml"):
        try:
            root = _xml(content)
            expected, path = ("map", "node") if extension == ".mm" else ("opml", "body/outline")
            if root.tag != expected:
                raise InvalidMaterial("请检查思维导图的文件类型")
            units = _nodes(root.findall(path))
        except (LookupError, ET.ParseError):
            raise InvalidMaterial("无法读取导图，请检查节点标题或重新导出文件") from None
    elif extension in (".docx", ".pptx", ".epub", ".xlsx", ".xmind"):
        stream = BytesIO(content)
        try:
            with ZipFile(stream) as archive:
                if sum(f.file_size for f in archive.infolist()) > 256 * 1024**2:
                    raise InvalidMaterial("解压后超过 256 MB，请拆分后重试")
                if len(set(archive.namelist())) != len(archive.infolist()):
                    raise InvalidMaterial("压缩包存在重复条目，请重新导出文件")
                if extension == ".epub":
                    units = _epub(archive)
                elif extension == ".xmind":
                    units = _xmind(archive)
                else:
                    units = {".docx": _docx, ".pptx": _pptx, ".xlsx": _xlsx}[extension](stream)
        except InvalidMaterial:
            raise
        except (
            BadZipFile,
            LookupError,
            TypeError,
            zlib.error,
            OSError,
            ValueError,
            SyntaxError,
            RuntimeError,
        ):
            raise InvalidMaterial(f"无法读取 {extension}，请检查文件或重新导出后重试") from None
    else:
        raise InvalidMaterial("不支持此文件格式，请检查文件扩展名")
    if not units or any("\x00" in u.text for u in units):
        raise InvalidMaterial("请提供非空的有效正文")
    for unit in units:
        unit.text = unit.text.strip()
    return units


def extract_figures(units: list[Unit]):
    figures = {}
    anchors = []
    for unit in units:
        hashes = []
        for data in unit.images:
            try:
                with Image.open(BytesIO(data)) as image:
                    if image.format in ("PNG", "JPEG", "GIF", "WEBP"):
                        mime = Image.MIME[image.format]
                        image.verify()
                    else:
                        output = BytesIO()
                        image.save(output, "PNG")
                        data, mime = output.getvalue(), "image/png"
            except (OSError, ValueError, SyntaxError, Image.DecompressionBombError):
                raise InvalidMaterial("无法读取插图，请检查图片或重新导出文件") from None
            digest = hashlib.sha256(data).hexdigest()
            figures[digest] = (mime, data)
            hashes.append(digest)
        anchors.append(list(dict.fromkeys(hashes)))
    return anchors, figures
