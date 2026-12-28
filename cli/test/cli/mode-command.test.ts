// karura mode と、karura init のモードの扱い(cli/src/commands/)のテスト。
// 同梱しているモードは、まだ中身がベースと同じため、ここではコマンドの表示とやりとりを確かめる。
// モードの違いによるファイルと成果物の扱いは、modules/mode-change.test.ts で確かめる
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { composeFiles } from '../../src/composition/compose.ts';
import { loadModes } from '../../src/composition/mode-list.ts';
import { applyInitPlan } from '../../src/init/apply.ts';
import { planInit } from '../../src/init/plan.ts';
import { MANIFEST_FILE } from '../../src/target-project/manifest.ts';
import { CANCELED, assertExitCode, exists, makeTempDir, readJson, readText, runKarura, runKaruraInTerminal, runKaruraWith, writeFile } from '../helpers.ts';
const MODES = loadModes().modes;
const LARGE_FILES = composeFiles('large');

/** 大規模モードで導入したプロジェクトを作る。karura init --mode large と同じ導入を、karura を起動せずに行う */
function installLarge(): string {
  const dir = makeTempDir();
  applyInitPlan(planInit(dir, LARGE_FILES, 'large'));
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
    assert.match(result.stdout, /^Current mode: Large-scale development \(large\)\n\nModes:\n\* large {11}Large-scale development\n {2}medium {10}/);
    assert.match(result.stdout, /To change the mode, run: karura mode <mode-id>/);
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
    assert.equal(result.stderr, `Error: KARURA is not installed in ${dir}\nTo install it, run: karura init --mode <mode-id>\nNothing was changed.\n`);
  });

  test('台帳が壊れていて今のモードが分からなければ、モードを指定して入れ直すコマンドを示して止める', () => {
    const dir = installLarge();
    const { mode, ...withoutMode } = readJson(dir, MANIFEST_FILE);
    assert.equal(mode, 'large');
    for (const [content, reason] of [
      ['{', 'not valid JSON.'],
      [JSON.stringify(withoutMode), '"mode" is missing.'],
      [JSON.stringify({ ...withoutMode, mode: 'huge' }), '"mode" must be one of: large, medium, poc.'],
    ] as const) {
      writeFile(dir, MANIFEST_FILE, content);
      const result = runMode(dir);
      assertExitCode(result, 1);
      assert.equal(
        result.stderr,
        `Error: .karura/manifest.json is broken: ${reason}\nTo reinstall in the mode you installed, run: karura init --mode <mode-id>\nNothing was changed.\n`,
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
    assert.equal(result.stdout, 'The mode is already Large-scale development (large). Nothing was changed.\n');
    const json = JSON.parse(runMode(dir, 'large', '--dry-run', '--json').stdout);
    assert.deepEqual([json.files, json.artifacts], [[], { unused: [], changed: [], missing: [] }]);
  });

  test('端末でなければ、計画を見るコマンドを示して止める', () => {
    const dir = installLarge();
    const result = runMode(dir, 'poc');
    assertExitCode(result, 1);
    assert.equal(
      result.stderr,
      'Error: Run the mode change in a terminal, so that you can confirm what will change.\nTo see what will change, run: karura mode poc --dry-run\nNothing was changed.\n',
    );
    assert.equal(readJson(dir, MANIFEST_FILE).mode, 'large');
  });

  test('--dry-run は計画を示し、何も書かない', () => {
    const dir = installLarge();
    const result = runMode(dir, 'poc', '--dry-run');
    assertExitCode(result, 0);
    assert.match(result.stdout, /^Mode change: Large-scale development \(large\) -> PoC \(poc\)\n/);
    assert.match(result.stdout, /Artifacts used in PoC that do not exist yet\n {2}docs\/D1\.business-requirements\/user-story-list\.md {2}\(\/d1-user-story-list\)/);
    assert.match(result.stdout, /Dry run: nothing was written to /);
    assert.ok(!exists(dir, '.karura/reports'));
    assert.equal(readJson(dir, MANIFEST_FILE).mode, 'large');
  });

  test('--dry-run --json は、Claude スキルが読む形の計画を出す', () => {
    const dir = installLarge();
    makeUserCreatedFile(dir, 'CLAUDE.md', '# 自分の規約\n');
    const result = runMode(dir, 'poc', '--dry-run', '--json');
    assertExitCode(result, 0);
    const json = JSON.parse(result.stdout);
    assert.deepEqual(json.from, { id: 'large', label: 'Large-scale development' });
    assert.deepEqual(json.to, { id: 'poc', label: 'PoC', notice: MODES.find(({ id }) => id === 'poc')!.notice });
    const claudeMd = json.files.find((file: { path: string }) => file.path === 'CLAUDE.md');
    assert.equal(claudeMd.action, 'conflict');
    assert.equal(claudeMd.reason, 'user-created');
    assert.match(claudeMd.diff, /^\+# 自分の規約$/m);
    const actionOf = (filePath: string) => json.files.find((file: { path: string }) => file.path === filePath)?.action;
    assert.equal(actionOf('.claude/settings.json'), 'skip');
    assert.equal(actionOf('.gitattributes'), 'skip');
    assert.ok(json.artifacts.missing.some((artifact: { skill: string }) => artifact.skill === 'd1-user-story-list'));
    assert.match(json.disclaimer, /^KARURA does not recreate existing artifacts\. Artifacts made in the previous mode may not fit the skills of the new mode\. Reviewing and recreating/);
  });

  test('最終確認でモード ID を打ち込むと、モードを変える', () => {
    const dir = installLarge();
    const result = switchInTerminal(dir, 'pco\npoc\n');
    assertExitCode(result, 0);
    assert.match(result.stdout, /Changing the mode from Large-scale development \(large\) to PoC \(poc\)\./);
    assert.match(result.stdout, /KARURA does not recreate existing artifacts\./);
    assert.match(result.stdout, /Type "poc", or press Enter to cancel\./);
    assert.match(result.stdout, /Changed the mode to PoC \(poc\)/);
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
    const reportPath = /The diff report was kept: (\S+)\n/.exec(result.stdout)?.[1];
    assert.match(result.stdout, /Canceled\. Nothing was changed\.\nThe diff report was kept: /);
    assert.ok(reportPath && exists(dir, reportPath), result.stdout);
  });

  test('確認の対象があれば、差分のレポートを書き、扱いを尋ねる', () => {
    const dir = installLarge();
    makeUserCreatedFile(dir, 'CLAUDE.md', '# 自分の規約\n');
    const result = switchInTerminal(dir, '1\npoc\n');
    assertExitCode(result, 0);
    assert.match(result.stdout, /review {7}CLAUDE\.md \(you created this file\)/);
    const reportPath = /You can review your changes in the diff report: (\S+)/.exec(result.stdout)?.[1];
    assert.ok(reportPath && exists(dir, reportPath), result.stdout);
    assert.match(result.stdout, /1\) Keep your files, and save KARURA's new versions next to them \(e\.g\. CLAUDE\.md -> CLAUDE\.karura\.md\)/);
    assert.match(result.stdout, /Merge KARURA's versions into your files/);
    assert.equal(readText(dir, 'CLAUDE.md'), '# 自分の規約\n');
    assert.ok(exists(dir, 'CLAUDE.karura.md'));
  });

  test('修正したファイルは、新旧のモードで Karura の版が同じでも確認し、「残す」ならそのまま残す', () => {
    const dir = installLarge();
    const recordedHash = readJson(dir, MANIFEST_FILE).files['CLAUDE.md'];
    writeFile(dir, 'CLAUDE.md', '# 修正した規約\n');
    const result = switchInTerminal(dir, '1\npoc\n');
    assertExitCode(result, 0);
    assert.match(result.stdout, /review {7}CLAUDE\.md \(you modified this file; KARURA's version has not changed\)/);
    assert.match(result.stdout, /You can review your changes in the diff report: /);
    assert.match(result.stdout, /1\) Keep your files as they are\n/);
    assert.doesNotMatch(result.stdout, /Merge KARURA's versions into your files/, '横に置くものが無ければ、取り込みを案内しない');
    assert.equal(readText(dir, 'CLAUDE.md'), '# 修正した規約\n');
    assert.ok(!exists(dir, 'CLAUDE.karura.md'));
    assert.equal(readJson(dir, MANIFEST_FILE).files['CLAUDE.md'], recordedHash, '次のモード変更でも、修正したファイルと分かるよう、Karura の版のハッシュを残す');
  });

  test('Karura の版が変わるファイルと変わらないファイルがあれば、「残す」の選択肢で、横に置くのは前者だけと示す', () => {
    const dir = installLarge();
    makeUserCreatedFile(dir, 'CLAUDE.md', '# 自分の規約\n');
    writeFile(dir, '.claude/skills/karura-mode/SKILL.md', '# 修正したスキル\n');
    const result = switchInTerminal(dir, '\n');
    assertExitCode(result, 1);
    assert.match(result.stdout, /review {7}\.claude\/skills\/karura-mode\/SKILL\.md \(you modified this file; KARURA's version has not changed\)/);
    assert.match(result.stdout, /1\) Keep your files, and save KARURA's new version next to each file that has one \(e\.g\. CLAUDE\.md -> CLAUDE\.karura\.md\)\n/);
  });

  test('導入したときとバージョンが違えば、同じバージョンを入れるコマンドを示して止める', () => {
    const dir = installLarge();
    const manifest = readJson(dir, MANIFEST_FILE);
    writeFile(dir, MANIFEST_FILE, JSON.stringify({ ...manifest, karuraVersion: '0.0.1' }));
    const result = runMode(dir, 'poc', '--dry-run');
    assertExitCode(result, 1);
    assert.match(result.stderr, /^Error: This project was installed with KARURA 0\.0\.1, but you are running KARURA /);
    assert.match(result.stderr, /first install the same version: npm install -g @acceler-digital\/karura@0\.0\.1\n/);
  });

  test('manifest.json が壊れていれば、作り直すコマンドを示して止める', () => {
    const dir = installLarge();
    writeFile(dir, MANIFEST_FILE, '{ "karuraVersion": "1", "mode": "large", "files": { "a": "not-a-hash" } }');
    const result = runMode(dir, 'poc', '--dry-run');
    assertExitCode(result, 1);
    assert.equal(
      result.stderr,
      'Error: .karura/manifest.json is broken: "files" is not in the expected format.\nTo reinstall in the mode you installed, run: karura init --mode <mode-id>\nNothing was changed.\n',
    );
  });

  test('manifest.json のパスが導入先の中のファイルを指していなければ、壊れているとみなして止める', () => {
    const dir = installLarge();
    const manifest = readJson(dir, MANIFEST_FILE);
    for (const filePath of ['../outside.md', 'docs/../../outside.md', '/outside.md', '..\\outside.md', 'docs//a.md', './a.md']) {
      writeFile(dir, MANIFEST_FILE, JSON.stringify({ ...manifest, files: { ...manifest.files, [filePath]: '0'.repeat(64) } }));
      const result = runMode(dir, 'poc', '--dry-run', '--json');
      assertExitCode(result, 1);
      assert.match(result.stderr, /^Error: \.karura\/manifest\.json is broken: "files" is not in the expected format\.\n/, filePath);
    }
  });
});

describe('karura init のモード', () => {
  test('--mode で指定したモードで導入し、モードを台帳に書く', () => {
    const dir = makeTempDir();
    const result = runKarura('init', dir, '--mode', 'poc');
    assertExitCode(result, 0);
    assert.match(result.stdout, /Installed into .*\n {3}Mode: PoC \(poc\)\n/);
    assert.equal(readJson(dir, MANIFEST_FILE).mode, 'poc');
    assert.ok(!Object.keys(readJson(dir, MANIFEST_FILE).files).some((file) => file.startsWith('.karura/')), '.karura/ は台帳に載せない');

    // --mode を付けずに入れ直すと、今のモードのまま
    const rerun = runKarura('init', dir);
    assertExitCode(rerun, 0);
    assert.match(rerun.stdout, /KARURA is already installed\n.*\n {3}Mode: PoC \(poc\)\n/);
  });

  test('端末でないときや --dry-run では、尋ねずに既定のモードを使う', () => {
    const dir = makeTempDir();
    const dryRun = runKaruraInTerminal({}, 'init', dir, '--dry-run');
    assertExitCode(dryRun, 0);
    assert.match(dryRun.stdout, /^Mode: Large-scale development \(large\)\n/m);
    assert.doesNotMatch(dryRun.stdout, /Which mode/);
    assert.deepEqual(fs.readdirSync(dir), []);
    assertExitCode(runKarura('init', dir), 0);
    assert.equal(readJson(dir, MANIFEST_FILE).mode, 'large');
  });

  test('端末で初めて導入するときは、モードを尋ねる', () => {
    const dir = makeTempDir();
    const result = runKaruraInTerminal({ input: 'x\n3\n' }, 'init', dir);
    assertExitCode(result, 0);
    assert.match(result.stdout, /Which mode do you want to use\?\n {2}1\) Large-scale development \(大規模開発\)\n {5}For large enterprise development\./);
    assert.match(result.stdout, /^ {2}2\) Small\/medium-scale development \(中小規模開発\)$/m);
    assert.match(result.stdout, /^ {2}3\) PoC \(PoC開発\)$/m);
    assert.match(result.stdout, /\? Select an option \[1-3\] \(default: 1\): /);
    assert.match(result.stdout, /Please enter 1, 2, or 3\./);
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
    assert.match(result.stderr, /in a terminal, so that you can confirm what will change\.\nTo see what will change, run: karura init .* --mode poc --dry-run\n/);
    const dryRun = runKarura('init', dir, '--mode', 'poc', '--dry-run');
    assertExitCode(dryRun, 0);
    assert.match(dryRun.stdout, /^Mode change: Large-scale development \(large\) -> PoC \(poc\)/);
  });
});

describe('使い方の誤り', () => {
  test('導入先を調べる前に、終了コード 2 で止める', () => {
    const dir = makeTempDir();
    for (const [args, message] of [
      [['mode', 'pco'], 'Error: Unknown mode: pco. Choose one of: large, medium, poc'],
      [['init', '--mode', 'pco'], 'Error: Unknown mode: pco. Choose one of: large, medium, poc'],
      [['mode', 'poc', 'large'], 'Error: mode takes at most one mode ID.'],
      [['mode', '--mode', 'poc'], 'Error: --mode can only be used with init. To change the mode, run: karura mode <mode-id>'],
      [['mode', '--force'], 'Error: --force cannot be used with mode.'],
      [['mode', '--dry-run'], 'Error: --dry-run needs a mode ID: karura mode <mode-id> --dry-run'],
      [['mode', 'poc', '--json'], 'Error: --json needs --dry-run when changing the mode.'],
      [['init', '--json'], 'Error: --json can only be used with mode.'],
    ] as const) {
      const result = runKaruraWith({ cwd: dir }, ...args);
      assertExitCode(result, 2);
      assert.equal(result.stderr, `${message}\n\nRun 'karura --help' for usage.\n`, args.join(' '));
    }
    assertExitCode(runKaruraWith({ cwd: dir }, 'init', '--mode'), 2);
    assert.deepEqual(fs.readdirSync(dir), []);
  });

  test('導入済みで今と違うモードを指定した init に --force を付けると止める', () => {
    const result = runKarura('init', installLarge(), '--mode', 'poc', '--force');
    assertExitCode(result, 2);
    assert.match(result.stderr, /^Error: --force cannot be used to change the mode\. Run again without --force, and check what will change\.\n/);
  });

  test('ヘルプのモードの一覧は modes.json から作り、既定のモードに (default) を付ける', () => {
    const result = runKarura('--help');
    assertExitCode(result, 0);
    assert.match(result.stdout, /Modes:\n {2}large {11}Large-scale development \(default\)\n {2}medium {10}Small\/medium-scale development\n {2}poc {13}PoC\n/);
    assert.match(result.stdout, /karura mode <mode-id> {3}Change the mode of the project in the current directory/);
  });
});
