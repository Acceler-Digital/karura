#!/usr/bin/env python3
"""成果物フロー図と成果物スキルから成果物一覧 CSV を生成する。

使い方:
    python scripts/generate-artifact-list.py [出力CSV]
    既定の出力: docs/D0.project-management/artifact-list.csv

列と情報源:
    フェーズ / 成果物名 / 上流成果物 … 成果物フロー図(docs/D0.project-management/artifact-flow.drawio.svg)
    スキル名                          … 下の SKILL_BY_FLOW_NAME(図の名前とスキルの対応表)
    出力パス / 単位                    … 各スキルの SKILL.md「output(アウトプット)する成果物」の表
    成果物略号                        … CLAUDE.md §8 の成果物略号の表

フロー図の読み取りルール(図の描き方に依存する):
    - フェーズ枠: ラベルが「D<数字>」で始まる箱。箱の中心が入っている枠を、その箱のフェーズとする
    - グループ: 箱の中心が別の大きな箱の中に入っていれば、外側をグループとみなす。
      グループに繋がる矢印は、中の成果物すべての上流として扱う
    - グループ自体は行に出さない(中の成果物はフェーズ直下の成果物として出す)。
      グループが上流のときは、中の成果物に展開して書く。
      ただしスキルと対応づいた箱(ドメイン要求仕様書群 等)は、中に箱があっても成果物として出す
    - 除外: フェーズ枠、フェーズ見出し(枠の外の帯)、枠線なしの注記、矢印ラベル、EXAMPLE_NAMES の例示用の箱
    - 名前の先頭/末尾にある長い括弧書き(8 文字以上)は注記とみなして名前から外す

図にないがスキルはある成果物は、同じフェーズの末尾に行を足す(上流は空欄)。
略号はスキルと対応づいた行にだけ付ける(グループの箱に誤って付かないようにするため)。
出力は UTF-8(BOM 付き。Excel でそのまま開けるようにするため)。標準ライブラリのみを使う。
"""

from __future__ import annotations

import base64
import csv
import html
import re
import sys
import urllib.parse
import xml.etree.ElementTree as ET
import zlib
from dataclasses import dataclass, field
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
FLOW_SVG = REPO_ROOT / "docs/D0.project-management/artifact-flow.drawio.svg"
SKILLS_DIR = REPO_ROOT / ".claude/skills"
CLAUDE_MD = REPO_ROOT / "CLAUDE.md"
DEFAULT_OUTPUT = REPO_ROOT / "docs/D0.project-management/artifact-list.csv"

HEADER = ["フェーズ", "成果物名", "成果物略号", "出力パス", "スキル名", "上流成果物", "単位"]
LIST_SEPARATOR = ", "
NOTE_MIN_LENGTH = 8

# フロー図の成果物名 → スキル名。図とスキルで名前が揃っていないため、対応はここで持つ
SKILL_BY_FLOW_NAME = {
    "ビジネス要件定義書(BRD)": "d1-business-requirement-document",
    "アクター一覧": "d1-actor-list",
    "ドメイン定義書": "d1-domain-definition-document",
    "プロダクト要求仕様書(PRD)": "d1-product-requirement-document",
    "ドメイン要求仕様書群": "d1-domain-requirement-document",
    "ドメイン共通要求仕様書": "d1-domain-common-requirement-document",
    "ユーザーストーリー一覧": "d1-user-story-list",
    "ユースケース一覧": "d1-use-case-list",
    "画面コンセプト": "d1-screen-concepts",
    "機能一覧": "d2-function-list",
    "外部システム一覧": "d2-external-system-list",
    "概念データモデル": "d2-conceptual-data-model",
    "C4モデルレベル1": "d2-c4-level1-system-context",
    "C4モデルレベル1シーケンス": "d2-c4-level1-sequences",
    "非機能要件定義書": "d2-non-functional-requirements",
    "画面一覧": "d2-screen-list",
    "画面遷移図": "d2-screen-flow-diagram",
    "C4モデルレベル2": "d3-c4-level2-container",
}

# 図の中で「1 ドメイン 1 冊」を示すための例示用の箱。成果物としては数えない
EXAMPLE_NAMES = re.compile(r"^ドメイン[A-Z]仕様書$")

# 出力パスのファイル名部分にあるプレースホルダ → 単位
UNIT_BY_PLACEHOLDER = [
    ("domain", "ドメインごと"),
    ("UC", "ユースケースごと"),
    ("ACT", "アクターごと"),
]


# ---------------------------------------------------------------- フロー図


@dataclass(eq=False)
class Box:
    id: str
    text: str
    style: str
    x: float
    y: float
    w: float
    h: float
    name: str = ""
    phase_num: int = 0
    groups: list[Box] = field(default_factory=list)  # 内側から外側の順
    own_upstream: list[Box] = field(default_factory=list)

    @property
    def center(self) -> tuple[float, float]:
        return self.x + self.w / 2, self.y + self.h / 2

    @property
    def area(self) -> float:
        return self.w * self.h

    def contains(self, point: tuple[float, float]) -> bool:
        px, py = point
        return self.x <= px <= self.x + self.w and self.y <= py <= self.y + self.h

    def upstream(self) -> list[Box]:
        result: list[Box] = []
        for b in [self, *self.groups]:
            for u in b.own_upstream:
                if u not in result and u is not self and u not in self.groups:
                    result.append(u)
        return result


def label_text(raw: str) -> str:
    """ラベル(HTML 断片)をプレーンテキストにする。改行や div の区切りは詰める(日本語の語中で切れているため)。"""
    s = re.sub(r"<br\s*/?>", "", raw or "", flags=re.I)
    s = re.sub(r"<[^>]*>", "", s)
    s = html.unescape(s).replace("\xa0", " ")
    s = re.sub(r"\s*\n\s*", "", s)
    return re.sub(r"\s+", " ", s).strip()


def strip_note(text: str) -> str:
    """名前の先頭/末尾にある長い括弧書きを外す。"""
    m = re.match(r"^(.+?)\s*[((]([^()()]+)[))]\s*$", text)
    if m and len(m.group(2)) >= NOTE_MIN_LENGTH:
        return m.group(1).strip()
    m = re.match(r"^[((]([^()()]+)[))]\s*(.+)$", text)
    if m and len(m.group(1)) >= NOTE_MIN_LENGTH:
        return m.group(2).strip()
    return text


def load_flow_model(svg_path: Path) -> ET.Element:
    """SVG の content 属性から draw.io の mxGraphModel を取り出す(圧縮/非圧縮の両方に対応)。"""
    m = re.search(r'\scontent="([^"]*)"', svg_path.read_text(encoding="utf-8"))
    if not m:
        raise SystemExit(f"{svg_path} に draw.io のデータ(content 属性)が見つかりません")
    diagram = ET.fromstring(html.unescape(m.group(1))).find("diagram")
    if diagram is None:
        raise SystemExit("draw.io データに diagram 要素がありません")
    model = diagram.find("mxGraphModel")
    if model is not None:
        return model
    data = zlib.decompress(base64.b64decode((diagram.text or "").strip()), -15).decode("utf-8")
    return ET.fromstring(urllib.parse.unquote(data))


def read_flow(svg_path: Path) -> tuple[list[Box], dict]:
    cells = []
    for el in load_flow_model(svg_path).find("root"):
        if el.tag == "mxCell":
            cell, attrs = el, dict(el.attrib)
        elif el.tag in ("UserObject", "object") and el.find("mxCell") is not None:
            cell = el.find("mxCell")
            attrs = {**cell.attrib, "id": el.get("id"), "value": el.get("label", "")}
        else:
            continue
        geo = cell.find("mxGeometry")
        g = geo.attrib if geo is not None else {}
        attrs["geo"] = tuple(float(g.get(k, 0)) for k in ("x", "y", "width", "height"))
        cells.append(attrs)

    boxes = [
        Box(c["id"], label_text(c.get("value", "")), c.get("style", ""), *c["geo"])
        for c in cells
        if c.get("vertex") == "1" and label_text(c.get("value", "")) and "edgeLabel" not in c.get("style", "")
    ]
    edges = [c for c in cells if c.get("edge") == "1"]

    frames = [b for b in boxes if re.match(r"^D\d+", b.text)]
    if not frames:
        raise SystemExit("フェーズ枠(「D<数字>」で始まる箱)が見つかりません")

    def frame_of(b: Box) -> Box | None:
        hits = [f for f in frames if f.contains(b.center)]
        return min(hits, key=lambda f: f.area) if hits else None

    def is_note(b: Box) -> bool:
        return "fillColor=none" in b.style and "strokeColor=none" in b.style

    artifacts = [b for b in boxes if b not in frames and not is_note(b) and frame_of(b)]
    for b in artifacts:
        b.phase_num = int(re.match(r"^D(\d+)", frame_of(b).text).group(1))
        b.name = strip_note(b.text)
        b.groups = sorted(
            (o for o in artifacts if o is not b and o.area > b.area and o.contains(b.center)), key=lambda o: o.area
        )

    by_id = {b.id: b for b in artifacts}
    stats = {"edges": len(edges), "unresolved": []}
    for e in edges:
        s, t = by_id.get(e.get("source")), by_id.get(e.get("target"))
        if not s or not t:
            stats["unresolved"].append(e.get("id"))
        elif s not in t.own_upstream:
            t.own_upstream.append(s)

    artifacts = [b for b in artifacts if not EXAMPLE_NAMES.match(b.name)]
    artifacts.sort(key=lambda b: (b.phase_num, b.x, b.y))
    return artifacts, stats


# ---------------------------------------------------------------- スキル


@dataclass
class Skill:
    name: str
    phase_num: int
    title: str
    output_paths: list[str]
    titles: list[str]


def section(md: str, heading: re.Pattern) -> str:
    lines, out, inside = md.splitlines(), [], False
    for line in lines:
        if line.startswith("## "):
            inside = bool(heading.search(line))
            continue
        if inside:
            out.append(line)
    return "\n".join(out)


def read_skills(skills_dir: Path) -> dict[str, Skill]:
    skills = {}
    for skill_md in sorted(skills_dir.glob("*/SKILL.md")):
        name = skill_md.parent.name
        m = re.match(r"^d(\d+)-", name)
        if not m:
            continue
        text = skill_md.read_text(encoding="utf-8")
        out = section(text, re.compile(r"(アウトプット|output)する成果物", re.I))
        paths = [p for p in re.findall(r"^\|\s*`([^`]+)`", out, flags=re.M) if p.startswith("docs/")]
        if not paths:
            continue  # 成果物を docs/ に出さないスキル(スキル作成用など)は対象外
        titles = []
        for tpl in sorted(skill_md.parent.glob("template*.md")):
            h1 = re.search(r"^# (.+)$", tpl.read_text(encoding="utf-8"), flags=re.M)
            if h1:
                t = re.sub(r"\{\{[^}]*\}\}", "", h1.group(1))
                t = re.sub(r"[((]\s*[))]", "", t).strip(" :::")
                if t:
                    titles.append(t)
        skills[name] = Skill(name, int(m.group(1)), titles[0] if titles else name, paths, titles)
    return skills


def output_path_cell(paths: list[str]) -> str:
    if len(paths) == 1:
        return paths[0]
    parents = {str(Path(p).parent).replace("\\", "/") for p in paths}
    return f"{parents.pop()}/" if len(parents) == 1 else LIST_SEPARATOR.join(paths)


def unit_cell(paths: list[str]) -> str:
    if len(paths) > 1:
        return "1式"
    filename = Path(paths[0]).name
    for key, unit in UNIT_BY_PLACEHOLDER:
        if re.search(rf"<[^>]*{key}[^>]*>", filename, flags=re.I):
            return unit
    return "複数" if "<" in filename else "1つ"


# ---------------------------------------------------------------- 略号(CLAUDE.md §8)


def normalize(name: str) -> str:
    return re.sub(r"[((][^()()]*[))]|\s", "", name)


def read_abbreviations(claude_md: Path) -> list[tuple[str, str]]:
    text = claude_md.read_text(encoding="utf-8")
    m = re.search(r"^### 成果物略号\s*$(.*?)^### ", text, flags=re.M | re.S)
    if not m:
        return []
    rows = re.findall(r"^\|\s*([^|]+?)\s*\|\s*`([^`]+)`", m.group(1), flags=re.M)
    return [(normalize(name), abbr) for name, abbr in rows]


def abbreviation_for(names: list[str], table: list[tuple[str, str]]) -> str:
    keys = [normalize(n) for n in names if n]
    for name, abbr in table:  # 完全一致を優先
        if name in keys:
            return abbr
    for name, abbr in table:  # 次に前方一致(「非機能要件」と「非機能要件定義書」等)
        if any(k.startswith(name) or name.startswith(k) for k in keys):
            return abbr
    return ""


# ---------------------------------------------------------------- 出力


def main() -> None:
    output_path = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else DEFAULT_OUTPUT

    artifacts, stats = read_flow(FLOW_SVG)
    skills = read_skills(SKILLS_DIR)
    abbreviations = read_abbreviations(CLAUDE_MD)

    warnings = []
    flow_names = {b.name for b in artifacts}  # グループを除く前の名前で照合する
    for flow_name, skill_name in SKILL_BY_FLOW_NAME.items():
        if flow_name not in flow_names:
            warnings.append(f"対応表の成果物名がフロー図にありません: {flow_name}")
        if skill_name not in skills:
            warnings.append(f"対応表のスキルが見つかりません: {skill_name}")

    # グループの箱(スキルと対応づかないもの)は行に出さず、上流では中の成果物に展開する
    groups = {g for b in artifacts for g in b.groups if g.name not in SKILL_BY_FLOW_NAME}
    leaves = [b for b in artifacts if b not in groups]

    def upstream_names(b: Box) -> list[str]:
        names: list[str] = []
        for u in b.upstream():
            members = [m for m in leaves if u in m.groups] if u in groups else [u]
            for m in members:
                if m is not b and m.name not in names:
                    names.append(m.name)
        return names

    rows = []
    for b in leaves:
        skill = skills.get(SKILL_BY_FLOW_NAME.get(b.name, ""))
        rows.append([
            f"D{b.phase_num}",
            b.name,
            abbreviation_for([b.name, *skill.titles], abbreviations) if skill else "",
            output_path_cell(skill.output_paths) if skill else "",
            skill.name if skill else "",
            LIST_SEPARATOR.join(upstream_names(b)),
            unit_cell(skill.output_paths) if skill else "",
        ])

    mapped = set(SKILL_BY_FLOW_NAME.values())
    skill_only = [s for s in skills.values() if s.name not in mapped]
    for s in sorted(skill_only, key=lambda s: (s.phase_num, s.name)):
        rows.append([
            f"D{s.phase_num}",
            s.title,
            abbreviation_for(s.titles, abbreviations),
            output_path_cell(s.output_paths),
            s.name,
            "",
            unit_cell(s.output_paths),
        ])

    rows.sort(key=lambda r: int(r[0][1:]))  # 安定ソート。図にないスキルの行は同じフェーズの末尾に入る

    with output_path.open("w", encoding="utf-8-sig", newline="") as f:
        writer = csv.writer(f, lineterminator="\n")
        writer.writerow(HEADER)
        writer.writerows(rows)

    try:
        shown = output_path.relative_to(REPO_ROOT)
    except ValueError:
        shown = output_path
    print(f"成果物一覧を出力しました: {shown}")
    print(f"  {len(rows)} 行(フロー図 {len(leaves)} 件 + 図にないスキル {len(skill_only)} 件)/ 矢印 {stats['edges']} 本")
    if skill_only:
        print(f"  フロー図にないスキル(上流は空欄): {', '.join(s.name for s in skill_only)}")
    if stats["unresolved"]:
        warnings.append(f"接続先が成果物でない矢印: {', '.join(stats['unresolved'])}")
    for w in warnings:
        print(f"  ⚠️ {w}", file=sys.stderr)


if __name__ == "__main__":
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
        sys.stderr.reconfigure(encoding="utf-8")
    main()
