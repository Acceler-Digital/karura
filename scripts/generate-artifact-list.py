#!/usr/bin/env python3
"""成果物フロー図と成果物スキルから成果物一覧 CSV を生成する。

使い方:
    python scripts/generate-artifact-list.py [出力CSV]
    既定の出力: docs/D0.project-management/artifact-list.csv

列と情報源:
    フェーズ / 成果物名 / 上流成果物 … 大規模の成果物フロー図(modes/large/artifact-flow.drawio.svg)
    スキル名                          … 各スキルの SKILL.md フロントマターの artifacts-ja(図の成果物名と同じ名前を書く)
    出力パス                          … 各スキルの SKILL.md「output(アウトプット)する成果物」の表
    成果物略号                        … CLAUDE.md §7 の成果物略号の表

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
その行の成果物名は artifacts-ja の先頭、無ければテンプレートの見出しとする。
略号はスキルと対応づいた行にだけ付ける(グループの箱に誤って付かないようにするため)。
出力は UTF-8(BOM 付き。Excel でそのまま開けるようにするため)。標準ライブラリのみを使う。
"""

from __future__ import annotations

import argparse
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
FLOW_SVG = REPO_ROOT / "modes/large/artifact-flow.drawio.svg"
SKILLS_DIR = REPO_ROOT / ".claude/skills"
CLAUDE_MD = REPO_ROOT / "CLAUDE.md"
DEFAULT_OUTPUT = REPO_ROOT / "docs/D0.project-management/artifact-list.csv"

HEADER = ["フェーズ", "成果物名", "成果物略号", "出力パス", "スキル名", "上流成果物"]
LIST_SEPARATOR = ", "
NOTE_MIN_LENGTH = 8

PHASE_LABEL = re.compile(r"^D(\d+)")
# 図の中で「1 ドメイン 1 冊」を示すための例示用の箱。成果物としては数えない
EXAMPLE_NAMES = re.compile(r"^ドメイン[A-Z]仕様書$")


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

    @property
    def is_note(self) -> bool:
        return "fillColor=none" in self.style and "strokeColor=none" in self.style

    def contains(self, point: tuple[float, float]) -> bool:
        px, py = point
        return self.x <= px <= self.x + self.w and self.y <= py <= self.y + self.h

    def upstream(self) -> list[Box]:
        """自身と、自身を囲むグループに繋がる上流の箱(重複・自身・自身のグループを除く)。"""
        result: list[Box] = []
        for b in [self, *self.groups]:
            for u in b.own_upstream:
                if u not in result and u is not self and u not in self.groups:
                    result.append(u)
        return result


@dataclass
class Flow:
    artifacts: list[Box]
    edge_count: int
    unresolved_edges: list[str]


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


def read_cells(svg_path: Path) -> list[dict]:
    """mxCell(UserObject/object で包まれたものを含む)を、属性と geo(x, y, 幅, 高さ)の辞書にする。"""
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
    return cells


def read_flow(svg_path: Path) -> Flow:
    cells = read_cells(svg_path)
    boxes = []
    for c in cells:
        text = label_text(c.get("value", ""))
        if c.get("vertex") == "1" and text and "edgeLabel" not in c.get("style", ""):
            boxes.append(Box(c["id"], text, c.get("style", ""), *c["geo"]))
    edges = [c for c in cells if c.get("edge") == "1"]

    frames = [b for b in boxes if PHASE_LABEL.match(b.text)]
    if not frames:
        raise SystemExit("フェーズ枠(「D<数字>」で始まる箱)が見つかりません")

    artifacts = []
    for b in boxes:
        if b in frames or b.is_note:
            continue
        hits = [f for f in frames if f.contains(b.center)]
        if not hits:
            continue  # フェーズ見出し等、枠の外にある箱
        frame = min(hits, key=lambda f: f.area)
        b.phase_num = int(PHASE_LABEL.match(frame.text).group(1))
        b.name = strip_note(b.text)
        artifacts.append(b)

    for b in artifacts:
        b.groups = sorted(
            (o for o in artifacts if o is not b and o.area > b.area and o.contains(b.center)), key=lambda o: o.area
        )

    by_id = {b.id: b for b in artifacts}
    unresolved = []
    for e in edges:
        source, target = by_id.get(e.get("source")), by_id.get(e.get("target"))
        if not source or not target:
            unresolved.append(e.get("id"))
        elif source not in target.own_upstream:
            target.own_upstream.append(source)

    artifacts = [b for b in artifacts if not EXAMPLE_NAMES.match(b.name)]
    artifacts.sort(key=lambda b: (b.phase_num, b.x, b.y))
    return Flow(artifacts, len(edges), unresolved)


# ---------------------------------------------------------------- スキル


@dataclass
class Skill:
    name: str
    phase_num: int
    output_paths: list[str]
    titles: list[str]  # テンプレートの見出し
    artifacts_ja: list[str]

    @property
    def title(self) -> str:
        """図にないスキルの行に出す成果物名。"""
        return (self.artifacts_ja or self.titles or [self.name])[0]


def section(md: str, heading: re.Pattern) -> str:
    """見出しが heading に合う「## 」節の本文を返す(該当する節が複数あれば連結する)。"""
    out, inside = [], False
    for line in md.splitlines():
        if line.startswith("## "):
            inside = bool(heading.search(line))
            continue
        if inside:
            out.append(line)
    return "\n".join(out)


def frontmatter_list(md: str, key: str) -> list[str]:
    """フロントマターから、ブロック形式(「  - 値」の行が続く)のリストを読む。標準ライブラリだけで読むため YAML の一部だけを扱う。"""
    m = re.match(r"---[ \t]*\n(.*?)\n---[ \t]*$", md, flags=re.S | re.M)
    if not m:
        return []
    values: list[str] = []
    inside = False
    for line in m.group(1).splitlines():
        if re.match(rf"^{re.escape(key)}:\s*$", line):
            inside = True
        elif inside and (item := re.match(r"^\s+-\s+(.+?)\s*$", line)):
            values.append(item.group(1).strip("'\""))
        elif inside:
            break
    return values


def template_titles(skill_dir: Path) -> list[str]:
    """テンプレートの H1 見出しから、プレースホルダと空の括弧を外した成果物名を集める。"""
    titles = []
    for tpl in sorted(skill_dir.glob("template*.md")):
        h1 = re.search(r"^# (.+)$", tpl.read_text(encoding="utf-8"), flags=re.M)
        if h1:
            t = re.sub(r"\{\{[^}]*\}\}", "", h1.group(1))
            t = re.sub(r"[((]\s*[))]", "", t).strip(" :::")
            if t:
                titles.append(t)
    return titles


def read_skills(skills_dir: Path) -> list[Skill]:
    skills = []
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
        skills.append(
            Skill(name, int(m.group(1)), paths, template_titles(skill_md.parent), frontmatter_list(text, "artifacts-ja"))
        )
    return skills


def output_path_cell(paths: list[str]) -> str:
    """出力パスが 1 つならそのまま、同じディレクトリに複数あればディレクトリ、それ以外は列挙する。"""
    if len(paths) == 1:
        return paths[0]
    parents = {Path(p).parent.as_posix() for p in paths}
    return f"{parents.pop()}/" if len(parents) == 1 else LIST_SEPARATOR.join(paths)


# ---------------------------------------------------------------- 略号(CLAUDE.md §7)


def normalize(name: str) -> str:
    return re.sub(r"[((][^()()]*[))]|\s", "", name)


def read_abbreviations(claude_md: Path) -> list[tuple[str, str]]:
    """成果物略号の表を (正規化した成果物名, 略号) の並びで返す。"""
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


# ---------------------------------------------------------------- 突き合わせ


@dataclass
class Row:
    phase_num: int
    name: str
    abbreviation: str = ""
    output_path: str = ""
    skill_name: str = ""
    upstream: list[str] = field(default_factory=list)

    def cells(self) -> list[str]:
        return [
            f"D{self.phase_num}",
            self.name,
            self.abbreviation,
            self.output_path,
            self.skill_name,
            LIST_SEPARATOR.join(self.upstream),
        ]


@dataclass
class ArtifactList:
    rows: list[Row]
    flow_row_count: int
    skill_only: list[Skill]
    warnings: list[str]


def map_skills_to_flow(skills: list[Skill], flow_names: set[str]) -> tuple[dict[str, Skill], list[str]]:
    """フロー図の成果物名 → スキルの対応を、各スキルの artifacts-ja から作る。"""
    skill_by_flow_name: dict[str, Skill] = {}
    warnings = []
    for s in skills:
        for name in s.artifacts_ja:
            if name in skill_by_flow_name:
                warnings.append(
                    f"artifacts-ja の成果物名が重複しています: {name}({skill_by_flow_name[name].name}, {s.name})"
                )
                continue
            skill_by_flow_name[name] = s
    for name, s in skill_by_flow_name.items():
        if name not in flow_names:
            warnings.append(f"artifacts-ja の成果物名がフロー図にありません: {name}({s.name})")
    warnings.extend(f"artifacts-ja がありません: {s.name}" for s in skills if not s.artifacts_ja)
    return skill_by_flow_name, warnings


def skill_row(
    phase_num: int, name: str, skill: Skill, abbreviation_names: list[str], abbreviations: list[tuple[str, str]]
) -> Row:
    """スキルと対応づいた行。略号は abbreviation_names のいずれかで引く。"""
    return Row(
        phase_num,
        name,
        abbreviation_for(abbreviation_names, abbreviations),
        output_path_cell(skill.output_paths),
        skill.name,
    )


def build_artifact_list(flow: Flow, skills: list[Skill], abbreviations: list[tuple[str, str]]) -> ArtifactList:
    # グループを除く前の名前で照合する
    skill_by_flow_name, warnings = map_skills_to_flow(skills, {b.name for b in flow.artifacts})

    # グループの箱(スキルと対応づかないもの)は行に出さず、上流では中の成果物に展開する
    groups = {g for b in flow.artifacts for g in b.groups if g.name not in skill_by_flow_name}
    leaves = [b for b in flow.artifacts if b not in groups]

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
        skill = skill_by_flow_name.get(b.name)
        if skill:
            row = skill_row(b.phase_num, b.name, skill, [b.name, *skill.titles], abbreviations)
        else:
            row = Row(b.phase_num, b.name)
        row.upstream = upstream_names(b)
        rows.append(row)

    mapped = {skill_by_flow_name[b.name].name for b in leaves if b.name in skill_by_flow_name}
    skill_only = sorted((s for s in skills if s.name not in mapped), key=lambda s: (s.phase_num, s.name))
    for s in skill_only:
        rows.append(skill_row(s.phase_num, s.title, s, [*s.artifacts_ja, *s.titles], abbreviations))

    rows.sort(key=lambda r: r.phase_num)  # 安定ソート。図にないスキルの行は同じフェーズの末尾に入る

    if flow.unresolved_edges:
        warnings.append(f"接続先が成果物でない矢印: {', '.join(flow.unresolved_edges)}")
    return ArtifactList(rows, len(leaves), skill_only, warnings)


# ---------------------------------------------------------------- 出力


def write_csv(path: Path, rows: list[Row]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8-sig", newline="") as f:
        writer = csv.writer(f, lineterminator="\n")
        writer.writerow(HEADER)
        writer.writerows(r.cells() for r in rows)


def report(path: Path, result: ArtifactList, edge_count: int) -> None:
    try:
        shown = path.relative_to(REPO_ROOT)
    except ValueError:
        shown = path
    print(f"成果物一覧を出力しました: {shown}")
    print(
        f"  {len(result.rows)} 行(フロー図 {result.flow_row_count} 件 + 図にないスキル {len(result.skill_only)} 件)"
        f"/ 矢印 {edge_count} 本"
    )
    if result.skill_only:
        print(f"  フロー図にないスキル(上流は空欄): {', '.join(s.name for s in result.skill_only)}")
    for w in result.warnings:
        print(f"  ⚠️ {w}", file=sys.stderr)


def main() -> None:
    parser = argparse.ArgumentParser(description="成果物フロー図と成果物スキルから成果物一覧 CSV を生成する。")
    default_shown = DEFAULT_OUTPUT.relative_to(REPO_ROOT).as_posix()
    parser.add_argument("output", nargs="?", type=Path, default=DEFAULT_OUTPUT, help=f"出力先の CSV(既定: {default_shown})")
    output_path = parser.parse_args().output.resolve()

    flow = read_flow(FLOW_SVG)
    result = build_artifact_list(flow, read_skills(SKILLS_DIR), read_abbreviations(CLAUDE_MD))
    write_csv(output_path, result.rows)
    report(output_path, result, flow.edge_count)


if __name__ == "__main__":
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
        sys.stderr.reconfigure(encoding="utf-8")
    main()
