---
name: karura-mode
description: KARURAのモード(大規模・中小規模・PoC等)の確認と変更を手伝う。`karura mode`が作る変更の計画を読み、モードを変えると何が起きるかを利用者が使っている言語で説明し、利用者が自分のターミナルで打つコマンドを示す。スキル自身はモードを変えない。「PoCから中規模にしたい」「大規模モードに切り替えて」のようにモードを変えたいと言われたとき、「今のモードは?」「どんなモードがある?」のように今のモードや選べるモードを尋ねられたとき、「モードを変え終わった」のようにモードを変えた後の案内を求められたときに呼び出す。
argument-hint: "[モードID]"
---

# KARURAのモード変更

モードを変えるのはCLI(`karura mode <モードID>`)です。CLIは、変更の内容を利用者に確認しながら、KARURAのファイル(スキル・`CLAUDE.md`・成果物フロー 等)を新しいモードの内容に入れ替えます。

このスキルは、CLIの`--dry-run --json`で計画を読み、変更で何が起きるか・利用者が何を失うか・次に何をすればよいかを、利用者が使っている言語で説明します。実際の変更は、利用者が別のターミナルで実行します。

## 遵守すべき重要ルール

1. **書き込む`karura`のコマンドを実行しない**: `karura`のコマンドのうち、実行してよいのは`karura mode --json`・`karura mode <モードID> --dry-run --json`・`karura --help`だけにする。モードの変更と導入は、利用者が自分の端末で確認に答えながら行うものであるため。
2. **ファイルを書き換えない**: KARURAのファイル(`.claude/`・`CLAUDE.md`・成果物フロー 等)と`.karura/`を書き換えない。例外は、利用者に頼まれたときの次の2つだけにする。
   - モードを変えた後の`*.karura.*`の取り込み(元のファイルの編集と、`*.karura.*`の削除。処理6)
   - 壊れた`.claude/settings.json`の修理([CLIが失敗したとき](#cliが失敗したとき))。台帳(`.karura/manifest.json`)は書き換えない
3. **成果物に触らない**: `docs/`配下の成果物を移さない・消さない・作り直さない。作り直しは、利用者が該当のスキルを呼んで行う。
4. **モードを勧めない**: どのモードがよいかを聞かれても、各モードの説明(`description`)を示すにとどめる。
5. **CLIの確認の答えを代わりに決めない**: 選択肢ごとに何が起きるかを説明し、どれを選ぶかは利用者に任せる。
6. **読み取れないことを推測で書かない**: 説明は、CLIの出力(計画のJSON・差分・エラーの表示)と導入先のファイルから読み取れることだけから行う。利用者がファイルを変えた理由などを推測で書かない。

## 処理

### 1. 今のモードを確かめる

プロジェクトの直下で`karura mode --json`を実行する。プロジェクトの直下は、`.karura/manifest.json`があるフォルダとする。Claude Codeを開いたフォルダに無ければ、親のフォルダを順にたどって探す。どこにも無ければ、Claude Codeを開いたフォルダで実行する(未導入の案内になる)。

成功すると、次の形のJSONが返る。

```json
{
  "current": "large",
  "modes": [
    { "id": "large", "label": "Large-scale development", "labelJa": "大規模開発", "description": "...", "notice": "..." },
    { "id": "poc", "label": "PoC", "labelJa": "PoC開発", "description": "...", "notice": "..." }
  ]
}
```

- 失敗したら、[CLIが失敗したとき](#cliが失敗したとき)のとおりに案内して終わる
- 今のモードや選べるモードを尋ねられただけなら、今のモードと、選べるモードを`label`(モードID)と`description`で示して終わる

### 2. 変更先を決める

- 利用者がモードを変え終えたと言っているなら、処理6へ進む
- 引数(`$ARGUMENTS`)か利用者の発言から、変更先のモードが`modes[]`の1つに決まれば、それを使う。発言がモードIDでなくても(「中規模」「PoC」等)、`label`と`description`から1つに決まればよい
- 利用者が言った今のモード(「PoCから」等)が`current`と違えば、今のモードは`current`であることを伝えたうえで進める
- 決まらなければ、選べるモードを`label`(モードID)と`description`で示し、利用者に選んでもらう
- 変更先が今のモード(`current`)と同じなら、すでにそのモードである旨を伝えて終わる

### 3. 計画を読む

処理1と同じフォルダで`karura mode <モードID> --dry-run --json`を実行する。何も書き込まないコマンドである。失敗したら、[CLIが失敗したとき](#cliが失敗したとき)のとおりに案内して終わる。

成功すると、次の形のJSONが返る。処理6で使うため、内容を覚えておく。

```json
{
  "from": { "id": "large", "label": "Large-scale development" },
  "to": { "id": "poc", "label": "PoC", "notice": "..." },
  "files": [
    { "path": ".claude/skills/d1-use-case-list/SKILL.md", "action": "overwrite" },
    { "path": ".claude/skills/d1-use-case-list/template.md", "action": "conflict", "reason": "modified", "diff": "--- ...\n+++ ...\n" }
  ],
  "artifacts": {
    "unused": [{ "path": "docs/...", "name": "..." }],
    "changed": [{ "path": "docs/...", "name": "...", "skill": "..." }],
    "missing": [{ "path": "docs/...", "name": "...", "skill": "..." }]
  },
  "disclaimer": "..."
}
```

| キー | 中身 |
|---|---|
| `files[].action` | `create`(作る)/ `restore`(利用者が消したKARURAのファイルを、確認なしに作り直す)/ `overwrite`(更新する)/ `skip`(そのまま。利用者が修正したファイルは含まない)/ `delete`(消す)/ `merge`(`.claude/settings.json`に足りない設定を足す)/ `conflict`(利用者に確認する) |
| `files[].reason` | `conflict`のときだけ。`modified`(利用者が修正した)/ `modified-same`(利用者が修正した、または前回の確認で「残す」を選んだファイルで、KARURAが用意した内容が新旧のモードで同じ)/ `modified-unused`(利用者が修正した、新しいモードで使わないファイル)/ `user-created`(新しいモードでKARURAが置くファイルと同じパスにある、台帳に無い利用者のファイル。利用者が作ったファイルか、前回の確認で「残す」を選んだファイル) |
| `files[].diff` | `conflict`のときだけ。`modified`・`modified-same`・`modified-unused`では`-`の側がKARURAが前に書き込んだ内容、`+`の側が利用者の手元の内容。`user-created`では`-`の側が新しいモードでKARURAが用意した内容、`+`の側が利用者の手元の内容。そのパスにフォルダ等のファイルでないものがあるときは空文字 |
| `artifacts.unused` | 新しいモードで使わなくなる成果物のファイル |
| `artifacts.changed` | 新旧どちらのモードにもあり、作り方(スキル・テンプレート・インプットする成果物のいずれか)が変わる成果物のファイル |
| `artifacts.missing` | 新しいモードで使うが、まだ無い成果物。`path`は`<…>`を含むことがある |
| `artifacts.*[].skill` | その成果物を作るスキルの名前。先頭に`/`は付かない |

### 4. 影響を説明する

計画を次の順に説明する。件数が0のものは省く。

1. **変更前と変更後のモード**: `from`・`to`の`label`(モードID)
2. **このモードへ変えるときの案内**: `to.notice`を示す
3. **確認の対象のファイル**: `action`が`conflict`のファイルを、`reason`の意味(処理3の表)とともに示す。`diff`の`-`の行と`+`の行の両方から、利用者がKARURAの書き込んだ内容から何を変えたか(足した・消した・書き換えた)を要約し、確認の答えで何が起きるかを、`reason`ごとに次のとおりに伝える

   | `reason` | 残す | 上書き |
   |---|---|---|
   | `modified`・`user-created` | 利用者のファイルを残し、新しいモードでKARURAが用意した内容を`*.karura.*`(例: `SKILL.md`は`SKILL.karura.md`)として横に置く | 利用者のファイルを`.karura/backup/<日時>/`へ写してから、新しいモードでKARURAが用意した内容で置き換える |
   | `modified-same` | 利用者のファイルを、そのまま残す。KARURAが用意した内容は新旧のモードで同じなので、`*.karura.*`は新しく置かない | `modified`と同じ |
   | `modified-unused` | 新しいモードでは使わないが、利用者のファイルとして、そのまま残す | 利用者のファイルを`.karura/backup/<日時>/`へ写してから、消す |

   - `modified-same`では、新しいモードの成果物の組み合わせに合うかを、利用者が見直すとよいことを添える
   - `diff`が空なら、そのパスにフォルダ等のファイルでないものがあることを伝える
   - `diff`が長いときは、見出しの単位で、どの章を変えたかにとどめる
4. **入るスキル・外れるスキル・変わるスキル**: `files[]`のうち`.claude/skills/<スキル名>/`配下のものを、スキル名ごとにまとめる。`skip`を除いた操作で次の3つに分け、スキル名で示す。`skip`と、`reason`が`modified-same`の`conflict`しか無いスキルは示さない(KARURAが用意した内容が変わらないため。3で説明する)
   - 入る: すべてが`create`か、`reason`が`user-created`の`conflict`であるスキル。`conflict`を含むなら、「上書き」を選んだときだけ、そのファイルが新しいモードでKARURAが用意した内容になることを添える
   - 外れる: すべてが`delete`か、`reason`が`modified-unused`の`conflict`であるスキル。`conflict`を含むなら、「残す」を選ぶとそのファイルは残り、`SKILL.md`が残ればClaude Codeはそのスキルを読み込み続けることを添える
   - 変わる: 入る・外れるのどちらでもないスキル。新しいモードでも使い、中身が新しいモードでKARURAが用意した内容に変わることを伝える。`conflict`を含むなら、3と同じく確認の答えで結果が変わることを添える
5. **スキル以外のKARURAのファイル**: `.claude/skills/`配下以外(`CLAUDE.md`・`.claude/hooks/`・`scripts/`等)で、`action`が`skip`・`conflict`以外のものを、パスと操作で示す。`restore`は、利用者が消したファイルを確認なしに作り直すことを添える
6. **使わなくなる成果物**: `artifacts.unused`をパスと成果物名(`name`)で示す。移すかどうかは、CLIが尋ねる(処理5の2)
7. **作り方が変わる成果物**: `artifacts.changed`をパスと成果物名で示す。前のモードのスキルで作ったものなので、新しいモードのスキル(`/<skill>`)での作り直しを検討するよう伝える
8. **まだ無い成果物**: `artifacts.missing`をパスと成果物名で示し、作るときに呼ぶスキル(`/<skill>`)を添える
9. **免責**: `disclaimer`を示す

### 5. コマンドを示す

利用者が別のターミナル(macOS・Linuxのターミナル、WindowsではGit BashかWSL)で打つコマンドを、コードブロックで示す。Claude Codeの中(`!`で打つコマンド等)では端末にならず、CLIがモードの変更を拒むため、Claude Codeの外で打つよう伝える。

- `cd`の先は、処理1で決めたプロジェクトの直下の絶対パスにし、`"`で囲む(空白を含むパスでも動くように)
- パスが`C:\Users\me\project`のようなWindowsの形なら、Git Bashでは`/c/Users/me/project`、WSLでは`/mnt/c/Users/me/project`の形に直して示す。利用者がどちらを使うか分からなければ、両方を示す

```bash
cd "/Users/me/project"
karura mode poc
```

あわせて、CLIが次の順に尋ねることと、選択肢ごとに何が起きるかを伝える。どの確認でも、Esc・Ctrl+C・Ctrl+Dでやめられ、KARURAのファイルは何も変わらない(差分のレポート`.karura/reports/mode-change-<日時>.diff`だけは残る)。

1. **確認の対象のファイルの扱い**(`conflict`があるときだけ。すべてのファイルに1つの答えが効き、ファイルごとには選べない)
   - 残す(1を選ぶ)・上書き(2を選ぶ): 何が起きるかは、`reason`ごとに処理4の3の表のとおり
   - キャンセル(3を選ぶ): 何も変えずに終わる。Enterだけのときもこれになる
2. **使わなくなる成果物を移すか**(`artifacts.unused`があるときだけ)
   - `y`なら`.karura/backup/<日時>/`へ移す。`N`かEnterだけなら、その場に残す。どちらでもモードの変更は続く
3. **最終確認**
   - 変更先のモードの案内文と免責の文言が出たあと、変更先のモードIDを打ち込むと変更が始まる。Enterだけならキャンセルになる

退避用のフォルダでは、Claude Codeが読み込まないように、名前が`.claude`のフォルダと`CLAUDE.md`のファイルは、名前の後ろに`.bk`を付けて置かれる(`.claude.bk/`・`CLAUDE.md.bk`)ことも伝える。退避したファイルを戻すときは、`.bk`を外してから写す。

CLIは、確認に答え終わってから書き込む前に、対象のファイルが変わっていないかを確かめ、変わっていれば止まる。確認に答えている間は、エディタなどでファイルを変えないよう伝える。

最後に、実行を終えたら知らせてほしいと伝えて、利用者の返事を待つ。

### 6. 変えた後に案内する

利用者が実行を終えたと伝えたら、次を行う。

1. **モードが変わったかを確かめる**: `karura mode --json`を実行し、`current`が変更先のモードIDかを確かめる。変わっていなければ、CLIに何と表示されたかを尋ね、次のとおりに案内して終わる

   | CLIの表示 | 案内 |
   |---|---|
   | `Canceled. Nothing was changed.` | KARURAのファイルも成果物も変わっていない。続けて`The diff report was kept: …`と出たときは、差分のレポートだけが残っている。変えるときは同じコマンドをもう一度実行すればよい |
   | `Error: Run the mode change in a terminal, so that you can confirm what will change.` | Claude Codeの中ではなく、別のターミナルで実行するよう伝える |
   | `Error: KARURA is not installed in` | `cd`でプロジェクトの直下に移れていない。パスの誤り(Windowsでは、Git Bashなら`/c/…`、WSLなら`/mnt/c/…`の形か)を確かめるよう伝える。`karura init`は勧めない |
   | `Error: The following files changed while you were answering:` | 何も変わっていない。確認の間にファイルが変わり、計画も変わったため、処理3からやり直す |
   | `Error: Cannot change the mode because the following files cannot be written:` | 何も変わっていない。並んだファイルと理由(ハードリンク・書き込みの権限 等)を伝え、直してからもう一度実行するよう伝える |
   | `Error: Could not finish changing the mode.` | 途中で止まった。2行目以降にある次にすること(ほかのアプリでファイルを閉じる 等)を伝え、同じコマンドをもう一度実行すれば最後まで終えられることを伝える |
   | そのほかの`Error:`で始まる表示 | [CLIが失敗したとき](#cliが失敗したとき)のとおりに案内する |

2. **`*.karura.*`の取り込みを案内する**: `.karura/manifest.json`の`files`のキーに`*.karura.*`のパス(例: `.claude/skills/d1-use-case-list/template.karura.md`)があれば、元のファイル(例: `template.md`)と読み比べ、何が違うかを説明する。`*.karura.*`にあるKARURAの変更を元のファイルに取り込んでから、`*.karura.*`を消すよう案内する。取り込みの編集と`*.karura.*`の削除は、利用者に頼まれたときだけ行う
3. **成果物を案内する**: 処理3で読んだ計画の`artifacts.changed`と`artifacts.missing`を、計画に並んでいる順に、呼ぶスキル(`/<skill>`)とともに示す
4. **セッションの開き直しを勧める**: 変わったスキルと`CLAUDE.md`を確実に読み込ませるため、Claude Codeの新しいセッションで作業を続けるよう伝える

会話が途切れて処理3の計画が手元に無いとき(新しいセッションで呼ばれたとき等)は、3を省く。モードを変えた後に`--dry-run`を実行しても、同じモードの指定になり、空の計画しか返らないため。

## CLIが失敗したとき

CLIの終了コードと、標準エラー出力の1行目から失敗の種類を見分け、次のとおりに案内する。

| CLIの結果 | 見分け方 | 案内 |
|---|---|---|
| `karura`コマンドが無い | `command not found`・`is not recognized`等 | KARURAをインストールするコマンドを示す。バージョンは`.karura/manifest.json`の`karuraVersion`に合わせる(`npm install -g @acceler-digital/karura@<バージョン>`)。`manifest.json`が無ければ、バージョンを付けずに示す |
| インストールしたKARURAが古い | 終了コード2で、`Unknown command: mode`・`Unknown option '--json'`等 | モードに対応していないバージョンであること。`karura`コマンドが無いときと同じく、`karuraVersion`のバージョンを入れ直すコマンドを示す |
| 未導入 | `Error: KARURA is not installed in` | 処理1で`.karura/manifest.json`が見つからなかったなら、モードの変更ではなく、導入になること。別のターミナルで`karura init --mode <モードID>`を実行するよう示す。選べるモードは`karura --help`の「Modes」で確かめられる |
| 導入したときとバージョンが違う | `Error: This project was installed with KARURA` | 表示の2行目にある、導入したバージョンを入れ直すコマンドを示す |
| 設定ファイルが壊れている | `Error: .karura/manifest.json is broken`・`Error: .claude/settings.json is broken` | 表示の2行目の直し方を伝える。台帳(`manifest.json`)が壊れているときは、どのモードで導入したかを利用者に尋ね、別のターミナルで`karura init --mode <モードID>`を実行して入れ直すよう示す。`settings.json`は、JSONのどこが壊れているかを示し、利用者に頼まれたら直してよい(遵守すべき重要ルール2) |
| KARURAのパッケージの不備 | `Error: Could not build the files to install`・`Error: Cannot read modes/modes.json`・`Error: modes/modes.json is broken`で始まる表示 | 利用者の環境ではなく、KARURAのパッケージの不備であること。CLIの表示をそのまま示し、KARURAの開発元(https://github.com/Acceler-Digital/karura/issues)に知らせるよう案内する |
| そのほか | — | CLIの表示をそのまま示し、2行目以降にある次にすることを伝える |
