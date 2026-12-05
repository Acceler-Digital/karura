"""C4モデル レベル2の図(.drawio.svg)から、つながっていない線と箱を見つける。

確かめること:
- すべての線の始点と終点が、図の中の箱(要素か枠)につながっている
- どの要素(人・コンテナ・データストア・外部システム)にも、自分か、自分を囲む枠に線がある

図のデータ(ルートの<svg>のcontent属性)は、圧縮されていても読む。標準ライブラリだけで動く。

使い方:
  python3 .claude/skills/d3-c4-level2-container/find-unconnected-lines-and-boxes.py                    Stopフックとして動く
  python3 .claude/skills/d3-c4-level2-container/find-unconnected-lines-and-boxes.py --check [図のパス]  図を確かめ、問題の一覧を出す
図のパスを省くと、docs/D3.system-design/c4-level2-container.drawio.svgを確かめる。

Stopフックとしては、SKILL.mdのfrontmatterから呼ぶため、スキルを呼んだあとのセッションでだけ動く。
- 図がまだ無ければ、何もしない
- 問題があれば(図のデータを読めない場合を含む)、終了コード2で止め、問題の一覧をClaudeに渡して直させる
- 止めたあとも問題が残っていれば(stop_hook_active)、もう止めずに、利用者に警告を見せて終える

--checkの終了コード: 0 問題なし / 1 問題あり(一覧を出す) / 2 図のデータを読めない
"""
from __future__ import annotations

import base64
import html
import json
import re
import sys
import zlib
import xml.etree.ElementTree as ET
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import unquote

REPO_ROOT = Path(__file__).resolve().parents[3]
DEFAULT_DIAGRAM = REPO_ROOT / "docs" / "D3.system-design" / "c4-level2-container.drawio.svg"

# 要素(人・コンテナ・データストア・外部システム)のセルのid。これに当たらない箱は枠として扱う
ELEMENT_ID = re.compile(r"^(act|cnt|ext)\d+$")


class DiagramReadError(ValueError):
    """図のデータを読めない"""


@dataclass(frozen=True)
class Rect:
    left: float
    top: float
    right: float
    bottom: float

    def contains(self, other: Rect) -> bool:
        return (self.left <= other.left and self.top <= other.top
                and other.right <= self.right and other.bottom <= self.bottom)


@dataclass(frozen=True)
class Box:
    """要素か枠"""
    id: str
    label: str
    rect: Rect

    @property
    def is_element(self) -> bool:
        return ELEMENT_ID.match(self.id) is not None


@dataclass(frozen=True)
class Line:
    id: str
    label: str
    source: str | None
    target: str | None


# ---------------------------------------------------------------- 図のデータを読む

def load_graph_model(path: Path) -> ET.Element:
    """ルートの<svg>のcontent属性から<mxGraphModel>を取り出す。圧縮されていれば展開する。"""
    content = ET.parse(path).getroot().get("content")
    if not content:
        raise DiagramReadError("content属性に図のデータがありません")
    diagram = ET.fromstring(content).find("diagram")
    if diagram is None:
        raise DiagramReadError("図のデータに<diagram>がありません")
    model = diagram.find("mxGraphModel")
    if model is not None:
        return model
    return ET.fromstring(decompress_diagram(diagram.text or ""))


def decompress_diagram(text: str) -> str:
    """draw.ioの圧縮(URLエンコード、raw deflate、base64の順にかけたもの)を戻す"""
    raw = zlib.decompress(base64.b64decode(text.strip()), -zlib.MAX_WBITS)
    return unquote(raw.decode("utf-8"))


def read_boxes_and_lines(model: ET.Element) -> tuple[dict[str, Box], list[Line]]:
    cells = {cell.get("id"): cell for cell in model.iter("mxCell")}
    line_cells = [cell for cell in cells.values() if cell.get("edge") == "1"]
    line_ids = {cell.get("id") for cell in line_cells}
    # 線の子セル(線に載せたラベル)は箱として扱わない
    box_cells = {cell_id: cell for cell_id, cell in cells.items()
                 if cell.get("vertex") == "1" and cell.get("parent") not in line_ids}

    boxes = {cell_id: Box(cell_id, plain_text(cell.get("value")), absolute_rect(cell_id, box_cells))
             for cell_id, cell in box_cells.items()}
    lines = [Line(cell.get("id"), plain_text(cell.get("value")), cell.get("source"), cell.get("target"))
             for cell in line_cells]
    return boxes, lines


def absolute_rect(cell_id: str, box_cells: dict[str, ET.Element]) -> Rect:
    """箱の絶対座標。draw.ioでグループにすると子の座標は親からの相対になるため、親をたどって足す。"""
    cell = box_cells[cell_id]
    geometry = cell.find("mxGeometry")
    if geometry is None:
        raise DiagramReadError(f"箱{cell_id}に座標がありません")
    left = float(geometry.get("x", 0))
    top = float(geometry.get("y", 0))
    parent_id = cell.get("parent")
    if parent_id in box_cells:
        parent_rect = absolute_rect(parent_id, box_cells)
        left += parent_rect.left
        top += parent_rect.top
    return Rect(left, top, left + float(geometry.get("width", 0)), top + float(geometry.get("height", 0)))


def plain_text(value: str | None) -> str:
    """セルのvalue(HTML)を、改行を空白にした素の文字列にする"""
    text = re.sub(r"<br\s*/?>", " ", value or "")
    return html.unescape(re.sub(r"<[^>]+>", "", text)).strip()


# ---------------------------------------------------------------- 確かめる

def find_lines_with_loose_ends(boxes: dict[str, Box], lines: list[Line]) -> list[str]:
    """始点か終点が箱につながっていない線を探し、問題の文にして返す"""
    def box_label(box_id: str | None) -> str:
        return boxes[box_id].label if box_id in boxes else "?"

    problems = []
    for line in lines:
        for end_name, box_id in (("始点", line.source), ("終点", line.target)):
            if box_id not in boxes:
                problems.append(f"線{line.id}({box_label(line.source)} → {box_label(line.target)})"
                                f"「{line.label}」の{end_name}が箱につながっていない")
    return problems


def find_elements_without_lines(boxes: dict[str, Box], lines: list[Line]) -> list[str]:
    """自分にも、自分を囲む枠にも線が無い要素を探し、問題の文にして返す"""
    connected_ids = {box_id for line in lines for box_id in (line.source, line.target)}
    connected_frames = [box for box in boxes.values()
                        if not box.is_element and box.id in connected_ids]

    problems = []
    for box in boxes.values():
        if not box.is_element or box.id in connected_ids:
            continue
        if any(frame.rect.contains(box.rect) for frame in connected_frames):
            continue
        problems.append(f"要素{box.id}「{box.label}」に、自分にも囲む枠にも線が無い")
    return problems


# ---------------------------------------------------------------- 報告する

NO_PROBLEMS = 0
HAS_PROBLEMS = 1
UNREADABLE = 2  # 図のデータを読めない


def report_problems(path: Path) -> tuple[int, str]:
    """図を確かめ、--checkの終了コードと、利用者に見せる文を返す"""
    try:
        boxes, lines = read_boxes_and_lines(load_graph_model(path))
    except (OSError, ET.ParseError, zlib.error, ValueError) as error:
        return UNREADABLE, f"{path}: 図のデータを読めません({error})"

    problems = find_lines_with_loose_ends(boxes, lines) + find_elements_without_lines(boxes, lines)
    if problems:
        return HAS_PROBLEMS, "\n".join([f"{path}: {len(problems)}件"] + [f"  {problem}" for problem in problems])

    element_count = sum(1 for box in boxes.values() if box.is_element)
    return NO_PROBLEMS, f"{path}: 問題なし(要素{element_count}・線{len(lines)})"


# ---------------------------------------------------------------- --checkで単体で走らせる

def run_check(path: Path) -> int:
    code, message = report_problems(path)
    print(message, file=sys.stderr if code == UNREADABLE else sys.stdout)
    return code


# ---------------------------------------------------------------- Stopフックとして動く

BLOCK = 2  # Stopフックで、Claudeを止めずに作業を続けさせる終了コード


def read_hook_input() -> dict:
    try:
        return json.load(sys.stdin)
    except json.JSONDecodeError:
        return {}


def show_user(message: str) -> int:
    print(json.dumps({"systemMessage": message}, ensure_ascii=False))
    return 0


def run_stop_hook() -> int:
    hook_input = read_hook_input()
    if not DEFAULT_DIAGRAM.exists():
        return 0
    code, message = report_problems(DEFAULT_DIAGRAM)
    if code == NO_PROBLEMS:
        return 0

    if hook_input.get("stop_hook_active"):
        return show_user(f"C4モデル レベル2の図に、直しきれていない問題が残っています。\n{message}")
    print(f"C4モデル レベル2の図に問題があります。直してから終えてください。\n{message}", file=sys.stderr)
    return BLOCK


def main(args: list[str]) -> int:
    if not args:
        return run_stop_hook()
    if args[0] == "--check" and len(args) <= 2:
        return run_check(Path(args[1]) if len(args) == 2 else DEFAULT_DIAGRAM)
    print("使い方: python3 .claude/skills/d3-c4-level2-container/find-unconnected-lines-and-boxes.py"
          " [--check [図のパス]]", file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
