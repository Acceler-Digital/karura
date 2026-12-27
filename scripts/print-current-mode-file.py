#!/usr/bin/env python3
"""スキルの、今のモード用のファイル(modes/<モード>/<ファイル名>)の中身を表示する。

SKILL.mdの中の「!`コマンド`」の行から呼ぶ。Claude Codeがこの行を表示結果に置き換えてからClaudeに渡すので、
Claudeには今のモードの内容だけが届く。

    python3 -I scripts/print-current-mode-file.py <スキルのフォルダ> <ファイル名>

今のモードは、karura initとkarura modeが書く.karura/manifest.jsonから読む。
このファイルが無いプロジェクト(KARURAのリポジトリ自身等)では、大規模(large)とみなす。
表示できなければエラーで終わる。このときClaude Codeはスキルを始めないので、間違った内容のまま進むことはない。
"""

import json
import sys
from pathlib import Path

MANIFEST = Path(__file__).resolve().parent.parent / ".karura/manifest.json"
MODE_WITHOUT_MANIFEST = "large"


def current_mode() -> str:
    if not MANIFEST.exists():
        return MODE_WITHOUT_MANIFEST
    return json.loads(MANIFEST.read_text(encoding="utf-8"))["mode"]


def main() -> None:
    skill_dir, file_name = Path(sys.argv[1]), sys.argv[2]
    mode = current_mode()
    path = skill_dir / "modes" / mode / file_name
    if not path.is_file():
        sys.exit(f"{skill_dir.name}には、今のモード({mode})用の{file_name}がありません: {path}")
    # Windowsでも文字化けしないよう、UTF-8のまま書き出す
    sys.stdout.buffer.write(path.read_bytes())


if __name__ == "__main__":
    main()
