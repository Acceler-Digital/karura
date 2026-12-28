<div align="center">
<img src="static/img/karura-logo.png" alt="KARURA" width="700" />

**ビジネス要求から保守運用まで、成果物を一貫生成する<br>エンタープライズ向けAI駆動開発総合フレームワーク**
 
[![License](https://img.shields.io/github/license/Acceler-Digital/karura?style=flat-square)](LICENSE)
[![Release](https://img.shields.io/github/v/release/Acceler-Digital/karura?include_prereleases&label=release&style=flat-square)](https://github.com/Acceler-Digital/karura/releases)
[![npm](https://img.shields.io/npm/v/@acceler-digital/karura?style=flat-square)](https://www.npmjs.com/package/@acceler-digital/karura)

[![成果物フロー](https://img.shields.io/badge/🗺_成果物フロー-181717?style=for-the-badge)](modes/large/artifact-flow.drawio.svg)
[![ハンドブック](https://img.shields.io/badge/📚_ハンドブック-181717?style=for-the-badge)](handbook/README.md)
[![corporate](https://img.shields.io/badge/🌐_corporate-acceler--digital.com-181717?style=for-the-badge)](https://www.acceler-digital.com/)
</div>

## 注記: 現在β版です

> [!NOTE]
> KARURAは現在 **β版（v0.x）** です。スキル・テンプレートは今後も多くの追加・変更を予定しています。

現在、KARURAについて多くのお問い合わせをいただいており、誠にありがとうございます。すでにプロジェクトで参照・利用を始めていただいている方も多いため、現時点の状態について以下の点にご留意ください。

- **スキル・テンプレートは今後大幅に増えます**: 成果物フローに定義した成果物のうち、現時点でスキル・テンプレートを収録しているのは一部のみです。今後順次追加していきます。
- **破壊的変更が入る可能性があります**: 正式版（v1.0）までは、スキル名・テンプレートの章構成・ID体系・成果物フロー等を、後方互換性を保たずに変更することがあります。
- **実プロジェクトで利用する場合は、バージョンを固定してください**: `npm install -g @acceler-digital/karura@<バージョン>`のようにインストールするバージョンを指定し、更新を取り込む際は差分を確認したうえで反映することを推奨します。公開済みのバージョンは、`npm view @acceler-digital/karura versions`または[リリース一覧](https://github.com/Acceler-Digital/karura/releases)で確認できます。

不具合のご報告や改善のご提案は [GitHub Issues](https://github.com/Acceler-Digital/karura/issues) までお寄せください。

## KARURAとは

KARURAは、Acceler DigitalのAI駆動開発の知見を体系化した、エンタープライズ向けAI駆動開発総合フレームワークです。大規模、且つ、ミッションクリティカルなシステム開発を対象に、生成AI(Claude Code等)を使ってビジネス要求からリリース・保守運用までの成果物を一貫した体系として生成するための仕組み一式を提供します。

成果物体系は金融機関を中心とした現場での実践における知見を中核としつつ、ISO/IEC/IEEE 12207をはじめとする国際規格や、ISTQBやPMBOK等業界標準ガイドを掛け合わせて構築されています。

> [!TIP]
> **まず実物を見たい方へ** - KARURAで実際に生成した成果物一式は[成果物サンプル(生命保険 新契約システム)](https://github.com/Acceler-Digital/karura-sample-artifacts-individual-life-insurance-new-business)で公開しています。

### KARURAの収録要素
| 収録要素 | 該当成果物 | 内容 |
| --- | --- | --- |
| **スキル定義** | [.claude/skills/](.claude/skills/) | Claudeが各成果物を生成・更新するための振る舞いルール。スラッシュコマンド`/<スキル名>`で呼び出し。 |
| **成果物テンプレート** | [.claude/skills/](.claude/skills/) 配下の各スキルの`template.md` | 成果物の骨組み(章構成・書き方ヒント)。AIが読み込んで記入するフォーマット。 |
| **プロジェクト共通規約** | [CLAUDE.md](CLAUDE.md) | プレースホルダ・ID表記・文体などの横断規約。Claude Codeが常に読み込み、各スキルの生成・更新時に適用。 |
| **成果物フロー** | [modes/large/artifact-flow.drawio.svg](modes/large/artifact-flow.drawio.svg) | 全成果物のinput/outputの依存関係・生成順の定義。モードごとに`modes/<モードID>/`に置き、導入すると、選んだモードのものが`docs/D0.project-management/`に入る |
| **表記規約フック** | [.claude/hooks/lint-text-style.py](.claude/hooks/lint-text-style.py) | Markdownの作成・編集直後に、和欧間スペースの自動修正やリンク切れの検出を行うClaude Codeのフック |
| **補助スクリプト** | [scripts/](scripts/) | 成果物に残った要確認マーカー・プレースホルダの集計(`find-unresolved-markers.py`)、成果物フローとスキルからの成果物一覧CSVの生成(`generate-artifact-list.py`) |
| **karuraコマンド** | [cli/](cli/) | 上記一式を自分のプロジェクトに導入するCLI。`npm install -g @acceler-digital/karura`でインストールし、`karura init`で導入する。導入後は`karura mode`でモードを切り替えられる。 |
 
## 成果物フロー

KARURAにおいて、中核となる考え方が[成果物フロー](modes/large/artifact-flow.drawio.svg)です。各成果物が何をインプットとし、何をアウトプットするのか、成果物同士の依存関係を定義したものであり、KARURAにおけるAIの挙動の根底になります。

各成果物はD0~D11のフェーズに分かれており、フェーズ単位の簡略版の全体像は以下の通りです。

```mermaid
flowchart LR
    classDef included fill:#2da44e,stroke:#2da44e,color:#fff
    classDef planned fill:#f6f8fa,stroke:#d0d7de,color:#57606a
 
    D1["D1 ビジネス要求"]:::included --> D2["D2 システム要件"]:::included
    D2 --> D3["D3 システム設計"]:::included
    D3 --> D4["D4 実装・UT・内部結合テスト(ITa)"]:::planned
    D4 --> D5["D5 E2Eテスト(ITb)"]:::planned
    D5 --> D6["D6 システムテスト"]:::planned
    D6 --> D7["D7 リリース"]:::planned
    D2 --> D10["D10 システム運用要件"]:::planned
    D10 --> D11["D11 システム運用設計"]:::planned
    D11 --> D6
    D2 -->D8["D8 テスト計画"]:::included
    D8 --> D4
    D8 -->D9["D9 テスト設計"]:::included
    D9 --> D5 & D6
    D0["D0 プロジェクトマネジメント(全フェーズ横断)"]:::planned
```

🟩 = 本リポジトリにスキルを収録しているフェーズ(フェーズ内の一部の成果物のみを含む)

## ハンドブック

KARURA全体の考え方と、各成果物の目的・作り込み/レビューの勘所は、リポジトリ直下の [handbook/](handbook/README.md) にまとめています。

## クイックスタート

### 環境準備

KARURAの利用に必要なツールは以下の通りです。用途に応じて導入してください(インストールが必要なものはすべてこの欄に集約しています)。

| ツール | 用途 | 備考 |
| --- | --- | --- |
| [Claude Code](https://code.claude.com/) | 成果物の生成・更新(必須) | — |
| `git` | バージョン管理(必須) | 通常はプリインストール済み |
| [Node.js](https://nodejs.org/) 24以降 | `karura`コマンドの実行(導入時のみ) | 導入したファイルの利用には不要 |
| [Python](https://www.python.org/) 3.9以降 | モードで分かれているスキルの読み込み(必須)、表記規約フック(`.claude/hooks/lint-text-style.py`)・補助スクリプト(マーカー集計・成果物一覧の生成)の実行 | 未導入だと、モードで分かれているスキル(ビジネス要件定義書 等)を使えず、和欧間スペースの自動修正やリンク切れの検出も行われない。macOSはXcode Command Line Toolsに同梱。**Windowsは`python3`コマンドで起動できるようにする必要がある** |

### 1. karuraコマンドをインストールする

最初に1回だけ、次のコマンドを実行します。以降は`karura`コマンドとして使えます。

```bash
npm install -g @acceler-digital/karura
```

- **権限エラー(`EACCES`)で止まる場合は、** [npm公式の対処法](https://docs.npmjs.com/resolving-eacces-permissions-errors-when-installing-packages-globally)を参照してください。
- **`karura`コマンドは、自動では新しいバージョンになりません。** `npm update -g @acceler-digital/karura`で更新します。インストール中のバージョンは`karura --version`で確認できます。

### 2. プロジェクトに導入する

自分のプロジェクトのディレクトリで、次のコマンドを実行します。

```bash
cd <自分のプロジェクト>
karura init
```

`.claude/`配下一式(スキル定義・テンプレート、表記規約フック、Claude Codeの設定)、共通規約(`CLAUDE.md`)、成果物フロー(`docs/D0.project-management/`)、補助スクリプト(`scripts/find-unresolved-markers.py`)がコピーされます。スキル定義・テンプレートは、プロジェクトの特性に合わせてカスタマイズして使う前提です。

- **モードを選べます。** プロジェクトの規模に合わせて、大規模(`large`)・中小規模(`medium`)・PoC(`poc`)のモードがあります。`karura init --mode poc`のように`--mode`で指定します。指定しなければ、ターミナルで実行したときはどのモードにするかを尋ね、それ以外のときは大規模(`large`)で導入します。モードは後から変えられます([モードを変える](#モードを変える)を参照)。
- **既存のファイルは、確認してから扱います。** 同じパスに内容の異なるファイルがあると、どうするかを尋ねます。既存のファイルを残してKARURAの版を別名(例: `CLAUDE.karura.md`)で置く、KARURAの版で上書きする、何もせずにやめる、の3つから選べます。尋ねずに上書きする場合は`--force`を付けます。`.claude/settings.json`だけは例外で、既存の設定を残したままKARURAの設定を足します。
- **実行前に確認できます。** `--dry-run`を付けると、書き込まずに操作の一覧だけを表示します。
- **バージョンを固定できます。** `npm install -g @acceler-digital/karura@<バージョン>`のように、インストールするバージョンを指定してください(冒頭の注記を参照)。
- **導入記録をコミットしてください。** 導入したバージョンとファイルごとのハッシュを`.karura/manifest.json`に記録します。今後のバージョンアップで使います。`.karura/`の中身は、すべてコミットしてください。
- **改行をそろえる`.gitattributes`も導入します。** テキストファイルの改行をLFにそろえます(Windowsのバッチファイル`.bat`・`.cmd`はCRLF)。Windowsで`core.autocrlf=true`のままcloneしても改行がCRLFにならず、KARURAが「修正したファイル」と誤って判定しないようにするためです。プロジェクトにすでに`.gitattributes`があれば、ほかのファイルと同じく、どうするかを尋ねます。
- **導入済みのファイルの更新は今後対応します。** `karura`コマンドを新しいバージョンにしても、導入済みのファイルは変わりません。カスタマイズを残したまま更新する`karura update`は未対応です。

KARURA本体を改変・コントリビュートする場合は、本リポジトリを`git clone`してください。コントリビュートの前に[CONTRIBUTING.md](CONTRIBUTING.md)(CLAへの同意 等)を確認してください。
 
### 3. 最初の成果物を生成する
 
プロジェクト立ち上げの起点はビジネス要件定義書です。導入したプロジェクトでClaude Codeを起動し、スラッシュコマンドを実行します。
 
```
/d1-business-requirement-document
```
 
以降は、導入された成果物フロー(`docs/D0.project-management/artifact-flow.drawio.svg`)に沿って、各成果物のスラッシュコマンド(`/d1-actor-list`、`/d2-function-list`など)を順に実行していきます。上流の成果物を入力として下流の成果物が生成されるため、生成順はフローに従ってください。
 
生成された成果物は`docs/<フェーズ>/`配下(例: `docs/D1.business-requirements/`)に配置していく運用を想定しています。`docs/`は導入先のプロジェクトの成果物を置く場所なので、本リポジトリには置いていません(生成物の実例は [成果物サンプル](#成果物サンプル) を参照)。

## モードを変える

導入したプロジェクトのモードは、後から変えられます。今のモードと選べるモードは、プロジェクトのディレクトリで次のコマンドを実行すると確認できます。

```bash
karura mode
```

モードを変えるときは、モードIDを付けて実行します。

```bash
karura mode medium
```

変更の内容を示し、確認に答えてもらいながら進めるため、ターミナルで直接実行してください。Claude Codeの中からは実行できません。

- **先に変更の内容を確認できます。** `--dry-run`を付けると、書き込まずに、変わるファイルと影響を受ける成果物の一覧だけを表示します。
- **修正したファイルは、どうするかを尋ねます。** KARURAが導入したファイルを修正していると、差分を`.karura/reports/`に書き出したうえで、残すか上書きするかを尋ねます。残す場合は、新しいモードのKARURAの版を別名(例: `CLAUDE.karura.md`)で横に置きます。上書きする場合は、修正したファイルを`.karura/backup/<日時>/`に退避してから書き換えます。
- **作成済みの成果物は作り直しません。** 新しいモードで使わなくなる成果物は、退避用のフォルダへ移すかを尋ねます。新しいモードのスキルに合わせた成果物の見直し・作り直しは、各スキルを実行して行ってください。
- **導入したときと同じバージョンの`karura`コマンドで実行してください。** バージョンが違うと、導入したバージョンを入れ直すコマンドを示して止まります。
- **途中で止まっても、同じコマンドをもう一度実行すれば最後まで終えられます。**
- **`karura init --mode`でも変えられます。** 導入済みのプロジェクトで今と違うモードを指定すると、`karura mode`と同じく、モードの変更として扱います。
- **Claude Codeから相談できます。** `/karura-mode`を実行すると、モードを変えると何が起きるかを説明し、ターミナルで実行するコマンドを示します。スキル自身はモードを変えません。

> [!NOTE]
> 中小規模(`medium`)とPoC(`poc`)では、成果物を絞った成果物フローと、それに対応するスキルだけが導入されます。スキルの内容はまだ大規模と同じです。

## 本リポジトリに含まれないもの

本リポジトリ(OSS版)は、KARURAの全体像を理解し、上流工程を中心に体験していただくためのものです。以下は**含まれません**。

- **全フェーズ・全成果物のスキル / テンプレート一式** — 成果物フローには80種類以上の成果物を定義していますが、本リポジトリには一部のフェーズのみを収録しています。今後も拡張を続けますが、全量を収録する予定はありません
- **導入・伴走サポート** — プロジェクトへの導入支援、成果物のレビュー、プロジェクト特性に合わせたスキル / テンプレートのカスタマイズ

全フェーズに対応した完全版の提供や、導入・伴走サポートが必要な場合は、別途ご契約のうえで提供しています。[Acceler Digital](https://www.acceler-digital.com/) までお問い合わせください。
 
## 付属ツール
 
### 要確認マーカーの集計
 
AIは自身で生成した内容に自信がない場合、要確認マーカーを付けます。`docs/`配下に残っている未確定マーカー(プレースホルダ`{{xxx}}`と要確認マーカー`要確認`)の件数・該当ファイル・行番号を以下で集計できます。レビュー時の気付き支援用で、CIでfailさせる目的ではありません(スクリプトは常にexit 0)。
 
```bash
python3 scripts/find-unresolved-markers.py
```
 
スクリプトは [scripts/find-unresolved-markers.py](scripts/find-unresolved-markers.py) です。マーカー記法は [CLAUDE.md](CLAUDE.md) §1〜§3を参照してください。

### 成果物一覧の生成

成果物フロー図と各スキルの定義から、全成果物の一覧をCSVで生成できます。成果物ごとに、フェーズ・成果物略号・出力パス・対応するスキル名・上流成果物を1行にまとめます。

```bash
python3 scripts/generate-artifact-list.py
```

既定の出力先は`docs/D0.project-management/artifact-list.csv`です。引数でパスを渡すと、別の場所に出力します。各列の情報源は次のとおりです。

| 列 | 情報源 |
| --- | --- |
| フェーズ・成果物名・上流成果物 | [成果物フロー図](modes/large/artifact-flow.drawio.svg)(大規模) |
| スキル名 | 各スキルの`SKILL.md`のフロントマター`artifacts-ja`(フロー図の成果物名と同じ名前を書く) |
| 出力パス | 各スキルの`SKILL.md`の「outputする成果物」の表 |
| 成果物略号 | [CLAUDE.md](CLAUDE.md) §7の成果物略号の表 |

フロー図にない成果物のスキルは、同じフェーズの末尾に上流成果物を空欄にして出力します。`artifacts-ja`の記載漏れや、フロー図と名前が合わない成果物があると、実行時に警告を表示します。フロー図の読み取りルールの詳細は、スクリプト冒頭のコメントを参照してください。

### CSV出力の文字コード

付属スクリプトが出力するCSVは、すべて**BOM付きUTF-8**です。Excelで開く想定のため、BOMを付けて文字化けを防いでいます。

> [!WARNING]
> プログラムからCSVを読み込む場合は、先頭のBOMに注意してください。たとえばPythonで`encoding="utf-8"`を指定して読み込むと、1列目の見出しの先頭にBOM(`\ufeff`)が残り、見出し名での列の参照に失敗するなどの不具合が起きることがあります。Pythonでは`encoding="utf-8-sig"`を指定して読み込んでください。
 
## リポジトリ構成
 
```
.
├── .claude/
│   ├── skills/                    # Claude スキル定義(フェーズ別、テンプレート同梱)
│   │   ├── d1-business-requirement-document/
│   │   │   ├── SKILL.md           # スキル本体(振る舞いルール)
│   │   │   └── template.md        # 成果物テンプレート(章構成・書き方ヒント入り)
│   │   └── ...                    # d0-* / d1-* / d2-* / d3-* / d8-* / d9-* 各スキル
│   ├── hooks/
│   │   └── lint-text-style.py     # 表記規約フック(和欧間スペースの自動修正・リンク切れ検出 等)
│   └── settings.json              # Claude Code 設定(表記規約フックの登録)
├── .github/workflows/             # karura コマンドのテストと npm 公開
├── cli/                           # karura コマンドの実装とテスト
├── handbook/                      # KARURA の設計思想・方法論の解説
├── modes/                         # モードの一覧(modes.json)と、モードごとの成果物フロー・部品
│   ├── large/                     # 大規模の成果物フロー
│   ├── medium/                    # 中小規模の成果物フロー
│   └── poc/                       # PoCの成果物フロー
├── scripts/
│   ├── find-unresolved-markers.py # 未確定マーカー集計
│   └── generate-artifact-list.py  # 成果物一覧CSVの生成
├── CLAUDE.md                      # 横断規約(プレースホルダ・ID 表記・文体 等)
├── CONTRIBUTING.md                # コントリビューションガイド(CLA への同意 等)
├── package.json                   # karura コマンド専用の npm パッケージ定義(他の用途には使わない)
└── SECURITY.md                    # 脆弱性の報告手順(セキュリティポリシー)
```

## 成果物サンプル
KARURAを使用した成果物サンプルとして、以下リポジトリをご用意しております。実際にプロジェクトに適用する前に、各成果物に対するイメージを掴む際にご利用ください。

👉 **[KARURA成果物サンプル - 生命保険 新契約システム](https://github.com/Acceler-Digital/karura-sample-artifacts-individual-life-insurance-new-business)**

## お問い合わせ
 
- **バグ報告・改善提案** — [GitHub Issues](https://github.com/Acceler-Digital/karura/issues)
- **完全版の提供・導入支援・伴走サポートのご相談** — Acceler Digitalのお問い合わせ窓口までお願いいたします。
[![corporate](https://img.shields.io/badge/🌐_corporate-acceler--digital.com-181717?style=for-the-badge)](https://www.acceler-digital.com/)


## ライセンス
 
本リポジトリに含まれるドキュメント・図・設定ファイル・スクリプトは [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0) の下で提供されます。全文は同梱の [LICENSE](LICENSE) を参照してください。