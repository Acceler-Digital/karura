#!/usr/bin/env python3
"""docs/配下に残っている未確定のマーカーを見つけ、ファイルごとの件数と行番号を表示する。

    python3 scripts/find-unresolved-markers.py

見つけるもの(書き方はCLAUDE.mdの§1・§3):
    - プレースホルダ: {{xxx}}
    - 要確認マーカー: ブロック記法とインライン記法。どちらも「要確認」を含むので、この文字列で見つける

レビューのときに気づくためのもので、CIを止める目的ではない。マーカーが残っていても終了コードは0にする。
スキルのテンプレートはプレースホルダを含むのが正しいので、docs/の外は見ない。
"""

import re
import sys
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DOCS_DIR = PROJECT_ROOT / "docs"

PLACEHOLDER = re.compile(r"\{\{[^}]+\}\}")
REVIEW_MARKER = re.compile("要確認")


def read_documents() -> dict[str, list[str]]:
    """docs/配下のテキストファイルを、プロジェクト直下からのパスと行の並びで返す。画像などのバイナリは除く"""
    documents = {}
    for path in sorted(DOCS_DIR.rglob("*")):
        if not path.is_file():
            continue
        content = path.read_bytes()
        if b"\0" not in content:
            documents[path.relative_to(PROJECT_ROOT).as_posix()] = content.decode("utf-8", errors="replace").split("\n")
    return documents


def find_line_numbers(documents: dict[str, list[str]], marker: re.Pattern) -> dict[str, list[int]]:
    """マーカーのあるファイルごとに、マーカーの行番号を返す。1行に2つあれば、同じ行番号を2回並べる"""
    found = {}
    for path, lines in documents.items():
        numbers = [number for number, line in enumerate(lines, start=1) for _ in marker.findall(line)]
        if numbers:
            found[path] = numbers
    return found


def print_files(title: str, found: dict[str, list[int]]) -> None:
    if not found:
        return
    print(f"\n  ── {title} ──")
    for path, numbers in sorted(found.items(), key=lambda item: -len(item[1])):
        print(f"    {path} ({len(numbers)}件): {', '.join(map(str, dict.fromkeys(numbers)))}行目")


def main() -> None:
    if not DOCS_DIR.is_dir():
        print("ℹ️  docs/が無いため、何も調べていません")
        return
    documents = read_documents()
    placeholders = find_line_numbers(documents, PLACEHOLDER)
    review_markers = find_line_numbers(documents, REVIEW_MARKER)
    if not placeholders and not review_markers:
        print("✅ 未確定のマーカーは残っていません(docs/)")
        return
    print("⚠️  未確定のマーカーが残っています(警告のみ・コミット可)\n")
    print(f"  プレースホルダ: {sum(map(len, placeholders.values()))}件")
    print(f"  要確認マーカー: {sum(map(len, review_markers.values()))}件")
    print_files("プレースホルダのあるファイル", placeholders)
    print_files("要確認マーカーのあるファイル", review_markers)


if __name__ == "__main__":
    # Windowsでも文字化けしないようにする
    sys.stdout.reconfigure(encoding="utf-8")
    main()
