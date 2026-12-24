import json
import re
from pathlib import Path
from typing import Annotated

import yaml
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import text


def load_pack(path):
    pack = json.loads(path.read_text(encoding="utf-8"))
    pack["skills"] = [(path.parent / skill / "SKILL.md").read_text(encoding="utf-8")
                      for skill in pack["skills"]]
    return pack


packs = {p.parent.name: load_pack(p) for p in
         (Path(__file__).resolve().parents[1] / "web/src/packs").glob("*/pack.json")}


def skill(raw):
    match = re.fullmatch(r"---\n(.+?)\n---\n(.+)", raw.replace("\r\n", "\n").strip(), re.S)
    if not match:
        raise ValueError("Invalid SKILL.md")
    try:
        header = yaml.load(match[1], Loader=yaml.BaseLoader)
    except (yaml.YAMLError, RecursionError) as exc:
        raise ValueError("Invalid SKILL.md header") from exc
    if not isinstance(header, dict):
        raise ValueError("Invalid SKILL.md header")
    name, description = header.get("name"), header.get("description")
    if (not isinstance(name, str) or len(name) > 64 or
            not re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*", name) or
            not isinstance(description, str) or not 1 <= len(description.strip()) <= 1024):
        raise ValueError("Invalid skill name or description")
    return name, match[2].strip()


class Drill(BaseModel, extra="forbid"):
    id: str = Field(pattern=r"^[0-9a-f]{64}$")
    answer: str = Field(min_length=1, max_length=16000)
    attempt: int = Field(default=1, strict=True, ge=1, le=9007199254740991)
    seconds: int = Field(ge=0)
    marked: list[int]


class Domain(BaseModel, extra="forbid"):
    pack: str = ""
    preset: str = ""
    skills: list[Annotated[str, Field(max_length=32000)]] = Field(default_factory=list, max_length=8)

    @model_validator(mode="after")
    def validate_mount(self):
        if self.pack and self.pack not in packs:
            raise ValueError("Unknown pack")
        if self.preset and (not self.pack or self.preset not in packs[self.pack]["conventions"]):
            raise ValueError("Unknown convention")
        items = [skill(s) for s in (packs[self.pack]["skills"] if self.pack else []) + self.skills]
        if len(dict(items)) != len(items):
            raise ValueError("Duplicate skills")
        self._instructions = "\n".join(f"{name}\n{body}" for name, body in sorted(items))
        if self.preset:
            self._instructions += "\n" + packs[self.pack]["conventions"][self.preset][0]
        return self

    def playbook(self, task):
        if not self._instructions:
            return ""
        return f"\nSKILL.md · {task}\n{self._instructions}\n"

    async def save(self, db, space_id):
        await db.execute(text("""
            INSERT INTO study_records (space_id,kind,id,body)
            VALUES (:space,'domain','active',CAST(:body AS jsonb))
            ON CONFLICT (space_id,kind,id) DO UPDATE SET body=excluded.body
        """), {"space": space_id, "body": self.model_dump_json()})


async def read_domain(db, space_id):
    value = await db.scalar(text("""
        SELECT body FROM study_records WHERE space_id=:space AND kind='domain' AND id='active'
    """), {"space": space_id})
    return Domain() if value is None else Domain.model_validate(value)
