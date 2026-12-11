// karura mode と、karura init のモードの扱い(cli/src/bin/karura.ts)のテスト。
// 同梱しているモードは、まだ中身がベースと同じため、ここではコマンドの表示とやりとりを確かめる。
// モードの違いによるファイルと成果物の扱いは、mode.test.ts で確かめる
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { composeFiles, loadModes } from '../src/lib/compose.ts';
import { applyPlan, planInit } from '../src/lib/init.ts';
import { MANIFEST_FILE } from '../src/lib/project-state.ts';
import { CANCELED, assertExitCode, exists, makeTempDir, readJson, readText, runKarura, runKaruraInTerminal, runKaruraWith, writeFile } from './helpers.ts';
const MODES = loadModes().modes;
const LARGE_FILES = composeFiles('large');

/** 大規模モードで導入したプロジェクトを作る。karura init --mode large と同じ導入を、karura を起動せずに行う */
function installLarge(): string {
  const dir = makeTempDir();
  applyPlan(planInit(dir, LARGE_FILES, 'large'));
  return dir;
}

const runMode = (dir: string, ...args: string[]) => runKaruraWith({ cwd: dir }, 'mode', ...args);
const switchInTerminal = (dir: string, input: string, mode = 'poc') => runKaruraInTerminal({ cwd: dir, input }, 'mode', mode);

/**
 * filePath を台帳から外し、利用者が同じパスに作ったファイル(仕様書 §7.3 のケース 3)にする。
 * 同梱しているモードは中身がベースと同じで、修正しただけではケース 7 になるため、ケース 3 はこうして作る
 */
function makeUserCreatedFile(dir: string, filePath: string, content: string): void {
  const manifest = readJson(dir, MANIFEST_FILE);
  delete manifest.files[filePath];
  writeFile(dir, MANIFEST_FILE, JSON.stringify(manifest));
  writeFile(dir, filePath, content);
}

describe('karura mode(今のモードの表示)', () => {
  test('今のモードに * を付けて、選べるモードを示す', () => {
    const result = runMode(installLarge());
    assertExitCode(result, 0);
    assert.match(result.stdout, /^今のモード: 大規模開発\(large\)\n\nモード:\n\* large {11}大規模開発\n {2}medium {10}/);
    assert.match(result.stdout, /モードを変えるには、次を実行してください: karura mode <mode-id>/);
  });

  test('--json なら、今のモードと modes.json の一覧を出す', () => {
    const result = runMode(installLarge(), '--json');
    assertExitCode(result, 0);
    assert.deepEqual(JSON.parse(result.stdout), { current: 'large', modes: MODES });
  });

  test('未導入なら、導入のコマンドを示して止める', () => {
    const dir = makeTempDir();
    const result = runMode(dir);
    assertExitCode(result, 1);
    assert.equal(result.stderr, `エラー: KARURAが導入されていません: ${dir}\n導入するには、次を実行してください: karura init --mode <mode-id>\n何も変更していません。\n`);
  });

  test('台帳が壊れていて今のモードが分からなければ、モードを指定して入れ直すコマンドを示して止める', () => {
    const dir = installLarge();
    const { mode, ...withoutMode } = readJson(dir, MANIFEST_FILE);
    assert.equal(mode, 'large');
    for (const [content, reason] of [
      ['{', 'JSONとして読めません。'],
      [JSON.stringify(withoutMode), '"mode"がありません。'],
      [JSON.stringify({ ...withoutMode, mode: 'huge' }), '"mode"は、large, medium, pocのどれかにしてください。'],
    ] as const) {
      writeFile(dir, MANIFEST_FILE, content);
      const result = runMode(dir);
      assertExitCode(result, 1);
      assert.equal(
        result.stderr,
        `エラー: .karura/manifest.jsonが壊れています: ${reason}\n導入したときのモードで入れ直すには、次を実行してください: karura init --mode <mode-id>\n何も変更していません。\n`,
      );
    }
    // 案内のとおり、モードを指定した init で入れ直せる
    assertExitCode(runKarura('init', dir, '--mode', 'large'), 0);
    assert.equal(readJson(dir, MANIFEST_FILE).mode, 'large');
    assertExitCode(runMode(dir), 0);
  });
});

describe('karura mode <モード ID>(モードの変更)', () => {
  test('今と同じモードなら、何もせずに成功する', () => {
    const dir = installLarge();
    const result = runMode(dir, 'large');
    assertExitCode(result, 0);
    assert.equal(result.stdout, 'モードはすでに大規模開発(large)です。何も変更していません。\n');
    const json = JSON.parse(runMode(dir, 'large', '--dry-run', '--json').stdout);
    assert.deepEqual([json.files, json.artifacts], [[], { unused: [], changed: [], missing: [] }]);
  });

  test('端末でなければ、計画を見るコマンドを示して止める', () => {
    const dir = installLarge();
    const result = runMode(dir, 'poc');
    assertExitCode(result, 1);
    assert.equal(
      result.stderr,
      'エラー: モードの変更では変わる内容を確認するため、ターミナルで実行してください。\n変わる内容を見るには、次を実行してください: karura mode poc --dry-run\n何も変更していません。\n',
    );
    assert.equal(readJson(dir, MANIFEST_FILE).mode, 'large');
  });

  test('--dry-run は計画を示し、何も書かない', () => {
    const dir = installLarge();
    const result = runMode(dir, 'poc', '--dry-run');
    assertExitCode(result, 0);
    assert.match(result.stdout, /^モードを変えます: 大規模開発\(large\) -> PoC\(poc\)\n/);
    assert.match(result.stdout, /PoCで使うが、まだ無い成果物\n {2}docs\/D1\.business-requirements\/business-requirement-document\.md {2}\(\/d1-business-requirement-document\)/);
    assert.match(result.stdout, /ドライランのため、何も書き込んでいません: /);
    assert.ok(!exists(dir, '.karura/reports'));
    assert.equal(readJson(dir, MANIFEST_FILE).mode, 'large');
  });

  test('--dry-run --json は、Claude スキルが読む形の計画を出す', () => {
    const dir = installLarge();
    makeUserCreatedFile(dir, 'CLAUDE.md', '# 自分の規約\n');
    const result = runMode(dir, 'poc', '--dry-run', '--json');
    assertExitCode(result, 0);
    const json = JSON.parse(result.stdout);
    assert.deepEqual(json.from, { id: 'large', label: '大規模開発' });
    assert.deepEqual(json.to, { id: 'poc', label: 'PoC', notice: MODES.find(({ id }) => id === 'poc')!.notice });
    const claudeMd = json.files.find((file: { path: string }) => file.path === 'CLAUDE.md');
    assert.equal(claudeMd.action, 'conflict');
    assert.equal(claudeMd.reason, 'user-created');
    assert.match(claudeMd.diff, /^\+# 自分の規約$/m);
    const actionOf = (filePath: string) => json.files.find((file: { path: string }) => file.path === filePath)?.action;
    assert.equal(actionOf('.claude/settings.json'), 'skip');
    assert.equal(actionOf('.gitattributes'), 'skip');
    assert.ok(json.artifacts.missing.some((artifact: { skill: string }) => artifact.skill === 'd1-business-requirement-document'));
    assert.match(json.disclaimer, /^KARURAは、既存の成果物を作り直しません。前のモードで作った成果物は、.*あります。成果物の見直しと作り直しは/);
  });

  test('最終確認でモード ID を打ち込むと、モードを変える', () => {
    const dir = installLarge();
    const result = switchInTerminal(dir, 'pco\npoc\n');
    assertExitCode(result, 0);
    assert.match(result.stdout, /大規模開発\(large\)からPoC\(poc\)へ、モードを変えます。/);
    assert.match(result.stdout, /KARURAは、既存の成果物を作り直しません。/);
    assert.match(result.stdout, /「poc」と入力するか、Enterだけ押してキャンセルしてください。/);
    assert.match(result.stdout, /モードをPoC\(poc\)に変えました/);
    assert.equal(readJson(dir, MANIFEST_FILE).mode, 'poc');
    assert.match(runMode(dir).stdout, /^\* poc /m);
  });

  test('キャンセルすると、何も変えずに終了コード 1 で止まる', () => {
    for (const input of ['\n', '']) {
      const dir = installLarge();
      const result = switchInTerminal(dir, input);
      assertExitCode(result, 1);
      assert.match(result.stdout, CANCELED, JSON.stringify(input));
      assert.equal(readJson(dir, MANIFEST_FILE).mode, 'large');
    }
  });

  test('確認の対象があってキャンセルしても、差分のレポートは残し、その場所を示す', () => {
    const dir = installLarge();
    makeUserCreatedFile(dir, 'CLAUDE.md', '# 自分の規約\n');
    const result = switchInTerminal(dir, '\n');
    assertExitCode(result, 1);
    const reportPath = /差分のレポートは残しています: (\S+)\n/.exec(result.stdout)?.[1];
    assert.match(result.stdout, /キャンセルしました。何も変更していません。\n差分のレポートは残しています: /);
    assert.ok(reportPath && exists(dir, reportPath), result.stdout);
  });

  test('確認の対象があれば、差分のレポートを書き、扱いを尋ねる', () => {
    const dir = installLarge();
    makeUserCreatedFile(dir, 'CLAUDE.md', '# 自分の規約\n');
    const result = switchInTerminal(dir, '1\npoc\n');
    assertExitCode(result, 0);
    assert.match(result.stdout, /確認 {6}CLAUDE\.md \(手元で作ったファイル\)/);
    const reportPath = /差分のレポートで確かめられます: (\S+)/.exec(result.stdout)?.[1];
    assert.ok(reportPath && exists(dir, reportPath), result.stdout);
    assert.match(result.stdout, /1\) 手元のファイルを残し、KARURAの新しい版を横に置く\(例: CLAUDE\.md -> CLAUDE\.karura\.md\)/);
    assert.match(result.stdout, /KARURAの版を手元のファイルに取り込んで/);
    assert.equal(readText(dir, 'CLAUDE.md'), '# 自分の規約\n');
    assert.ok(exists(dir, 'CLAUDE.karura.md'));
  });

  test('修正したファイルは、新旧のモードで Karura の版が同じでも確認し、「残す」ならそのまま残す', () => {
    const dir = installLarge();
    const recordedHash = readJson(dir, MANIFEST_FILE).files['CLAUDE.md'];
    writeFile(dir, 'CLAUDE.md', '# 修正した規約\n');
    const result = switchInTerminal(dir, '1\npoc\n');
    assertExitCode(result, 0);
    assert.match(result.stdout, /確認 {6}CLAUDE\.md \(手元で変更したファイル。KARURAの版は変わらない\)/);
    assert.match(result.stdout, /差分のレポートで確かめられます: /);
    assert.match(result.stdout, /1\) 手元のファイルを、そのまま残す\n/);
    assert.doesNotMatch(result.stdout, /KARURAの版を手元のファイルに取り込んで/, '横に置くものが無ければ、取り込みを案内しない');
    assert.equal(readText(dir, 'CLAUDE.md'), '# 修正した規約\n');
    assert.ok(!exists(dir, 'CLAUDE.karura.md'));
    assert.equal(readJson(dir, MANIFEST_FILE).files['CLAUDE.md'], recordedHash, '次のモード変更でも、修正したファイルと分かるよう、Karura の版のハッシュを残す');
  });

  test('Karura の版が変わるファイルと変わらないファイルがあれば、「残す」の選択肢で、横に置くのは前者だけと示す', () => {
    const dir = installLarge();
    makeUserCreatedFile(dir, 'CLAUDE.md', '# 自分の規約\n');
    writeFile(dir, '.claude/skills/d1-actor-list/SKILL.md', '# 修正したスキル\n');
    const result = switchInTerminal(dir, '\n');
    assertExitCode(result, 1);
    assert.match(result.stdout, /確認 {6}\.claude\/skills\/d1-actor-list\/SKILL\.md \(手元で変更したファイル。KARURAの版は変わらない\)/);
    assert.match(result.stdout, /1\) 手元のファイルを残し、KARURAの新しい版があるファイルは、その版を横に置く\(例: CLAUDE\.md -> CLAUDE\.karura\.md\)\n/);
  });

  test('導入したときとバージョンが違えば、同じバージョンを入れるコマンドを示して止める', () => {
    const dir = installLarge();
    const manifest = readJson(dir, MANIFEST_FILE);
    writeFile(dir, MANIFEST_FILE, JSON.stringify({ ...manifest, karuraVersion: '0.0.1' }));
    const result = runMode(dir, 'poc', '--dry-run');
    assertExitCode(result, 1);
    assert.match(result.stderr, /^エラー: このプロジェクトはKARURA 0\.0\.1で導入されていますが、実行しているのはKARURA /);
    assert.match(result.stderr, /先に同じバージョンを入れてください: npm install -g @acceler-digital\/karura@0\.0\.1\n/);
  });

  test('manifest.json が壊れていれば、作り直すコマンドを示して止める', () => {
    const dir = installLarge();
    writeFile(dir, MANIFEST_FILE, '{ "karuraVersion": "1", "mode": "large", "files": { "a": "not-a-hash" } }');
    const result = runMode(dir, 'poc', '--dry-run');
    assertExitCode(result, 1);
    assert.equal(
      result.stderr,
      'エラー: .karura/manifest.jsonが壊れています: "files"の形が正しくありません。\n導入したときのモードで入れ直すには、次を実行してください: karura init --mode <mode-id>\n何も変更していません。\n',
    );
  });
});

describe('karura init のモード', () => {
  test('--mode で指定したモードで導入し、モードを台帳に書く', () => {
    const dir = makeTempDir();
    const result = runKarura('init', dir, '--mode', 'poc');
    assertExitCode(result, 0);
    assert.match(result.stdout, /導入先: .*\n {3}モード: PoC\(poc\)\n/);
    assert.equal(readJson(dir, MANIFEST_FILE).mode, 'poc');
    assert.ok(!Object.keys(readJson(dir, MANIFEST_FILE).files).some((file) => file.startsWith('.karura/')), '.karura/ は台帳に載せない');

    // --mode を付けずに入れ直すと、今のモードのまま
    const rerun = runKarura('init', dir);
    assertExitCode(rerun, 0);
    assert.match(rerun.stdout, /KARURAは導入済みです\n.*\n {3}モード: PoC\(poc\)\n/);
  });

  test('端末でないときや --dry-run では、尋ねずに既定のモードを使う', () => {
    const dir = makeTempDir();
    const dryRun = runKaruraInTerminal({}, 'init', dir, '--dry-run');
    assertExitCode(dryRun, 0);
    assert.match(dryRun.stdout, /^モード: 大規模開発\(large\)\n/m);
    assert.doesNotMatch(dryRun.stdout, /どのモード/);
    assert.deepEqual(fs.readdirSync(dir), []);
    assertExitCode(runKarura('init', dir), 0);
    assert.equal(readJson(dir, MANIFEST_FILE).mode, 'large');
  });

  test('端末で初めて導入するときは、モードを尋ねる', () => {
    const dir = makeTempDir();
    const result = runKaruraInTerminal({ input: 'x\n3\n' }, 'init', dir);
    assertExitCode(result, 0);
    assert.match(result.stdout, /どのモードを使いますか\?\n {2}1\) 大規模開発\(large\)\n {5}大規模なエンタープライズ開発向け。/);
    assert.match(result.stdout, /\? 番号を選んでください \[1-3\] \(既定: 1\): /);
    assert.match(result.stdout, /1、2、または3を入力してください。/);
    assert.equal(readJson(dir, MANIFEST_FILE).mode, 'poc');

    const withEnter = makeTempDir();
    assertExitCode(runKaruraInTerminal({ input: '\n' }, 'init', withEnter), 0);
    assert.equal(readJson(withEnter, MANIFEST_FILE).mode, 'large');

    const canceled = makeTempDir();
    const cancelResult = runKaruraInTerminal({ input: '' }, 'init', canceled);
    assertExitCode(cancelResult, 1);
    assert.match(cancelResult.stdout, CANCELED);
    assert.deepEqual(fs.readdirSync(canceled), []);
  });

  test('導入済みで今と違うモードを指定すると、モードの変更として扱う', () => {
    const dir = installLarge();
    const result = runKarura('init', dir, '--mode', 'poc');
    assertExitCode(result, 1);
    assert.match(result.stderr, /ターミナルで実行してください。\n変わる内容を見るには、次を実行してください: karura init .* --mode poc --dry-run\n/);
    const dryRun = runKarura('init', dir, '--mode', 'poc', '--dry-run');
    assertExitCode(dryRun, 0);
    assert.match(dryRun.stdout, /^モードを変えます: 大規模開発\(large\) -> PoC\(poc\)/);
  });
});

describe('使い方の誤り', () => {
  test('導入先を調べる前に、終了コード 2 で止める', () => {
    const dir = makeTempDir();
    for (const [args, message] of [
      [['mode', 'pco'], 'エラー: モード「pco」はありません。次から選んでください: large, medium, poc'],
      [['init', '--mode', 'pco'], 'エラー: モード「pco」はありません。次から選んでください: large, medium, poc'],
      [['mode', 'poc', 'large'], 'エラー: modeに指定できるモードIDは1つだけです。'],
      [['mode', '--mode', 'poc'], 'エラー: --modeは、initでだけ使えます。モードを変えるには、次を実行してください: karura mode <mode-id>'],
      [['mode', '--force'], 'エラー: --forceは、modeでは使えません。'],
      [['mode', '--dry-run'], 'エラー: --dry-runには、モードIDが要ります: karura mode <mode-id> --dry-run'],
      [['mode', 'poc', '--json'], 'エラー: モードを変えるときの--jsonには、--dry-runが要ります。'],
      [['init', '--json'], 'エラー: --jsonは、modeでだけ使えます。'],
    ] as const) {
      const result = runKaruraWith({ cwd: dir }, ...args);
      assertExitCode(result, 2);
      assert.equal(result.stderr, `${message}\n\n使い方は、karura --helpで確かめてください。\n`, args.join(' '));
    }
    assertExitCode(runKaruraWith({ cwd: dir }, 'init', '--mode'), 2);
    assert.deepEqual(fs.readdirSync(dir), []);
  });

  test('導入済みで今と違うモードを指定した init に --force を付けると止める', () => {
    const result = runKarura('init', installLarge(), '--mode', 'poc', '--force');
    assertExitCode(result, 2);
    assert.match(result.stderr, /^エラー: モードを変えるときは、--forceを使えません。--forceを付けずにもう一度実行し、変わる内容を確かめてください。\n/);
  });

  test('ヘルプのモードの一覧は modes.json から作り、既定のモードに (default) を付ける', () => {
    const result = runKarura('--help');
    assertExitCode(result, 0);
    assert.match(result.stdout, /モード:\n {2}large {11}大規模開発\(既定\)\n {2}medium {10}中小規模開発\n {2}poc {13}PoC\n/);
    assert.match(result.stdout, /karura mode <mode-id> {3}カレントディレクトリのプロジェクトのモードを変える/);
  });
});
