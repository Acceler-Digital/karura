// karura コマンドの表示と、利用者とのやりとり(cli/src/bin/karura.ts・cli/src/commands/)のテスト
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { VERSION } from '../../src/composition/package-info.ts';
import { MANIFEST_FILE } from '../../src/target-project/manifest.ts';
import {
  CANCELED,
  OWN_CLAUDE_MD,
  TAGLINE,
  assertExitCode,
  exists,
  homeEnv,
  isKaruraFile,
  makeProject,
  makeTempDir,
  readJson,
  readText,
  runKarura,
  runKaruraInTerminal,
  runKaruraWith,
  spawnKaruraInTerminal,
  writeFile,
} from '../helpers.ts';

const NEXT_STEP_TO_MERGE = /^ {7}CLAUDE\.karura\.md {2}-> {2}CLAUDE\.md$/m;
// 初めて導入するときは、端末ならモードを尋ねる。モードの選択肢を確かめるテスト以外では、モードを指定して尋ねさせない
const MODE_LARGE = ['--mode', 'large'];

describe('導入後の表示', () => {
  test('導入すると次の手順を表示し、ファイル数は表示しない', () => {
    const dir = makeTempDir();
    const result = runKaruraWith({ cwd: dir }, 'init');
    assertExitCode(result, 0);
    // 出力が端末でないため、ロゴは表示しない
    assert.doesNotMatch(result.stdout, TAGLINE);
    assert.match(result.stdout, /^ {7}claude$/m);
    assert.match(result.stdout, /^ {7}\/d1-business-requirement-document$/m);
    // 導入先がカレントディレクトリなら、移動のコマンドは出さない
    assert.doesNotMatch(result.stdout, /^ +cd /m);
    assert.doesNotMatch(result.stdout, /\d+ files?/);
  });

  test('導入先がカレントディレクトリと違えば、移動のコマンドも示す', () => {
    const result = runKaruraWith({ cwd: makeTempDir() }, 'init', path.join('my project', 'app'));
    assertExitCode(result, 0);
    assert.ok(result.stdout.includes(`       cd "${path.join('my project', 'app')}"\n       claude\n`));
  });

  test('再実行して書き込むものがなければ、導入済みと表示する', () => {
    const dir = makeTempDir();
    const first = runKarura('init', dir);
    assertExitCode(first, 0);
    assert.match(first.stdout, /^KARURA is ready!\n {3}Installed into /m);

    const rerun = runKarura('init', dir);
    assertExitCode(rerun, 0);
    assert.match(rerun.stdout, /^KARURA is already installed\n {3}Nothing to change in /m);
    assert.doesNotMatch(rerun.stdout, /KARURA is ready!/);
    assert.match(rerun.stdout, /^ {7}\/d1-business-requirement-document$/m);
  });
});

describe('ロゴ', () => {
  test('初めて導入するときだけ表示する', () => {
    const dir = makeTempDir();
    const first = runKaruraInTerminal({}, 'init', dir, ...MODE_LARGE);
    assertExitCode(first, 0);
    assert.match(first.stdout, TAGLINE);

    // 導入済みのフォルダで再実行したとき
    const rerun = runKaruraInTerminal({}, 'init', dir);
    assertExitCode(rerun, 0);
    assert.doesNotMatch(rerun.stdout, TAGLINE);

    // 導入後に編集したファイルの扱いを選んで導入したとき
    writeFile(dir, 'CLAUDE.md', '# 編集した規約\n');
    const afterEdit = runKaruraInTerminal({ input: '1\n' }, 'init', dir);
    assertExitCode(afterEdit, 0);
    assert.doesNotMatch(afterEdit.stdout, TAGLINE);
  });

  test('最初に尋ねる前に、1 回だけ表示する', () => {
    const ownFile = { 'CLAUDE.md': OWN_CLAUDE_MD };
    for (const [input, args, firstQuestion] of [
      // モードと、既存のファイルの扱いの両方を尋ねるとき
      ['1\n1\n', [], 'Which mode do you want to use?'],
      // 既存のファイルの扱いだけを尋ねるとき
      ['1\n', MODE_LARGE, 'The following files already exist'],
    ] as const) {
      const result = runKaruraInTerminal({ input }, 'init', makeProject(ownFile), ...args);
      assertExitCode(result, 0);
      const [beforeLogo, afterLogo, ...rest] = result.stdout.split(TAGLINE);
      assert.equal(beforeLogo?.includes(firstQuestion), false, firstQuestion);
      assert.equal(afterLogo?.includes(firstQuestion), true, firstQuestion);
      assert.deepEqual(rest, [], 'ロゴは 1 回だけ');
    }
  });

  test('尋ねずに失敗するときは表示しない', () => {
    const homeDir = makeTempDir();
    const home = runKaruraInTerminal({ env: homeEnv(homeDir) }, 'init', homeDir);
    assertExitCode(home, 1);
    assert.doesNotMatch(home.stdout, TAGLINE);

    // 上書きもできない衝突があるときと、--dry-run で衝突を示すとき
    const withDirectory = makeProject({ 'CLAUDE.md/note.md': '' });
    const withOwnFile = makeProject({ 'CLAUDE.md': OWN_CLAUDE_MD });
    for (const args of [['init', withDirectory, ...MODE_LARGE], ['init', withOwnFile, '--dry-run']]) {
      const conflicted = runKaruraInTerminal({}, ...args);
      assertExitCode(conflicted, 1);
      assert.doesNotMatch(conflicted.stdout, TAGLINE, args.join(' '));
    }
  });
});

describe('内容の違う既存のファイルがあると、どうするかを尋ねる', () => {
  // 内容の違う CLAUDE.md がある導入先で karura init を動かし、尋ねられたら input を答える
  const initAnswering = (input: string) => {
    const dir = makeProject({ 'CLAUDE.md': OWN_CLAUDE_MD });
    return { dir, result: runKaruraInTerminal({ input }, 'init', dir, ...MODE_LARGE) };
  };

  test('3 つの選択肢を示す', () => {
    const { result } = initAnswering('3\n');
    assert.match(result.stdout, /already exist and differ from KARURA's versions:\n\n {2}CLAUDE\.md\n/);
    assert.match(result.stdout, /1\) Keep your files.*CLAUDE\.karura\.md/);
    assert.match(result.stdout, /2\) Overwrite your files/);
    assert.match(result.stdout, /3\) Cancel/);
  });

  test('1(残す)を選ぶと、KARURA の版を別名で置き、まとめる手順を示す', () => {
    const { dir, result } = initAnswering('1\n');
    assertExitCode(result, 0);
    assert.equal(readText(dir, 'CLAUDE.md'), OWN_CLAUDE_MD);
    assert.ok(isKaruraFile(dir, 'CLAUDE.karura.md', 'CLAUDE.md'));
    assert.ok(exists(dir, '.claude/settings.json'), 'ほかのファイルは導入する');
    assert.match(result.stdout, /Merge KARURA's versions into your files/);
    assert.match(result.stdout, NEXT_STEP_TO_MERGE);
    // 導入記録には、KARURA が書いたファイルだけを残す
    const { files } = readJson(dir, MANIFEST_FILE);
    assert.ok(Object.hasOwn(files, 'CLAUDE.karura.md'));
    assert.ok(!Object.hasOwn(files, 'CLAUDE.md'));

    // まとめる前に再実行しても、同じことを尋ね、まとめる手順を示し続ける
    const rerun = runKaruraInTerminal({ input: '1\n' }, 'init', dir);
    assertExitCode(rerun, 0);
    assert.match(rerun.stdout, /KARURA is already installed/);
    assert.match(rerun.stdout, NEXT_STEP_TO_MERGE);
  });

  test('2(上書き)を選ぶと、KARURA の版で上書きする', () => {
    const { dir, result } = initAnswering('2\n');
    assertExitCode(result, 0);
    assert.ok(isKaruraFile(dir, 'CLAUDE.md'));
    assert.ok(!exists(dir, 'CLAUDE.karura.md'));
    assert.match(result.stdout, /overwritten +CLAUDE\.md/);
  });

  test('キャンセルすると、何も書き込まずに終了コード 1 で止まる', () => {
    // 3 を選ぶ・Enter だけ・入力の終わり(Ctrl+D)は、いずれもキャンセル
    for (const input of ['3\n', '\n', '']) {
      const { dir, result } = initAnswering(input);
      assertExitCode(result, 1);
      assert.match(result.stdout, CANCELED, JSON.stringify(input));
      assert.deepEqual(fs.readdirSync(dir), ['CLAUDE.md'], JSON.stringify(input));
    }
  });

  test('Esc を押すと、キャンセルする', async () => {
    const dir = makeProject({ 'CLAUDE.md': OWN_CLAUDE_MD });
    const child = spawnKaruraInTerminal('init', dir, ...MODE_LARGE);
    let stdout = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      const isFirstPrompt = !stdout.includes('Select an option') && chunk.includes('Select an option');
      stdout += chunk;
      // 尋ねられたら Esc だけを送る。入力は閉じないので、Esc で抜けなければ止まったままになる
      if (isFirstPrompt) child.stdin.write('\x1b');
    });
    const timer = setTimeout(() => child.kill(), 5000);
    const status = await new Promise<number | null>((resolve) => child.on('close', resolve));
    clearTimeout(timer);
    assert.equal(status, 1, stdout);
    assert.match(stdout, CANCELED);
    assert.deepEqual(fs.readdirSync(dir), ['CLAUDE.md']);
  });

  test('選択肢にない答えなら、尋ね直す', () => {
    const { dir, result } = initAnswering('x\n1\n');
    assertExitCode(result, 0);
    assert.match(result.stdout, /Please enter 1, 2, or 3\./);
    assert.ok(exists(dir, 'CLAUDE.karura.md'));
  });

  test('上書きしても解消できない衝突もあるときは、尋ねずに止める', () => {
    const dir = makeProject({ 'CLAUDE.md': OWN_CLAUDE_MD, '.claude/settings.json': '{ 壊れた JSON' });
    const result = runKaruraInTerminal({ input: '1\n' }, 'init', dir, ...MODE_LARGE);
    assertExitCode(result, 1);
    assert.doesNotMatch(result.stdout, /How do you want to handle them\?/);
    assert.match(result.stderr, /settings\.json \(not valid JSON\)/);
    assert.deepEqual(fs.readdirSync(dir).sort(), ['.claude', 'CLAUDE.md']);
  });
});

describe('コマンドライン', () => {
  test('--version はパッケージのバージョンを表示する', () => {
    const result = runKarura('--version');
    assertExitCode(result, 0);
    assert.equal(result.stdout.trim(), VERSION);
  });

  test('引数なしではヘルプを表示する', () => {
    const result = runKarura();
    assertExitCode(result, 0);
    assert.match(result.stdout, /karura init \[dir\]/);
  });

  test('不明なコマンド・オプションは終了コード 2 で止まる', () => {
    for (const args of [['deploy'], ['init', '--bogus'], ['init', 'a', 'b']]) {
      assertExitCode(runKarura(...args), 2);
    }
  });
});
