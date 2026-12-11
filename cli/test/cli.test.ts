// karura コマンドの表示と、利用者とのやりとり(cli/src/bin/karura.ts)のテスト
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { VERSION } from '../src/lib/compose.ts';
import { MANIFEST_FILE } from '../src/lib/project-state.ts';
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
} from './helpers.ts';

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
    assert.match(first.stdout, /^KARURAの準備ができました!\n {3}導入先: /m);

    const rerun = runKarura('init', dir);
    assertExitCode(rerun, 0);
    assert.match(rerun.stdout, /^KARURAは導入済みです\n {3}変更するものはありません: /m);
    assert.doesNotMatch(rerun.stdout, /KARURAの準備ができました!/);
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

    // 既存のファイルの扱いを選んで、初めて導入するとき
    const withOwnFile = runKaruraInTerminal({ input: '1\n' }, 'init', makeProject({ 'CLAUDE.md': OWN_CLAUDE_MD }), ...MODE_LARGE);
    assertExitCode(withOwnFile, 0);
    assert.match(withOwnFile.stdout, TAGLINE);
  });

  test('導入できないときは表示しない', () => {
    const homeDir = makeTempDir();
    const home = runKaruraInTerminal({ env: homeEnv(homeDir) }, 'init', homeDir);
    assertExitCode(home, 1);
    assert.doesNotMatch(home.stdout, TAGLINE);

    // 衝突して、キャンセルを選んだとき
    const dir = makeProject({ 'CLAUDE.md': OWN_CLAUDE_MD });
    for (const args of [['init', dir, ...MODE_LARGE], ['init', dir, '--dry-run']]) {
      const conflicted = runKaruraInTerminal({ input: '3\n' }, ...args);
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
    assert.match(result.stdout, /すでにあり、KARURAの版と内容が違います:\n\n {2}CLAUDE\.md\n/);
    assert.match(result.stdout, /1\) 既存のファイルを残し.*CLAUDE\.karura\.md/);
    assert.match(result.stdout, /2\) 既存のファイルをKARURAの版で上書きする/);
    assert.match(result.stdout, /3\) キャンセルする/);
  });

  test('1(残す)を選ぶと、KARURA の版を別名で置き、まとめる手順を示す', () => {
    const { dir, result } = initAnswering('1\n');
    assertExitCode(result, 0);
    assert.equal(readText(dir, 'CLAUDE.md'), OWN_CLAUDE_MD);
    assert.ok(isKaruraFile(dir, 'CLAUDE.karura.md', 'CLAUDE.md'));
    assert.ok(exists(dir, '.claude/settings.json'), 'ほかのファイルは導入する');
    assert.match(result.stdout, /KARURAの版を手元のファイルに取り込んで/);
    assert.match(result.stdout, NEXT_STEP_TO_MERGE);
    // 導入記録には、KARURA が書いたファイルだけを残す
    const { files } = readJson(dir, MANIFEST_FILE);
    assert.ok(Object.hasOwn(files, 'CLAUDE.karura.md'));
    assert.ok(!Object.hasOwn(files, 'CLAUDE.md'));

    // まとめる前に再実行しても、同じことを尋ね、まとめる手順を示し続ける
    const rerun = runKaruraInTerminal({ input: '1\n' }, 'init', dir);
    assertExitCode(rerun, 0);
    assert.match(rerun.stdout, /KARURAは導入済みです/);
    assert.match(rerun.stdout, NEXT_STEP_TO_MERGE);
  });

  test('2(上書き)を選ぶと、KARURA の版で上書きする', () => {
    const { dir, result } = initAnswering('2\n');
    assertExitCode(result, 0);
    assert.ok(isKaruraFile(dir, 'CLAUDE.md'));
    assert.ok(!exists(dir, 'CLAUDE.karura.md'));
    assert.match(result.stdout, /上書き +CLAUDE\.md/);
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
      const isFirstPrompt = !stdout.includes('番号を選んでください') && chunk.includes('番号を選んでください');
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
    assert.match(result.stdout, /1、2、または3を入力してください。/);
    assert.ok(exists(dir, 'CLAUDE.karura.md'));
  });

  test('上書きしても解消できない衝突もあるときは、尋ねずに止める', () => {
    const dir = makeProject({ 'CLAUDE.md': OWN_CLAUDE_MD, '.claude/settings.json': '{ 壊れた JSON' });
    const result = runKaruraInTerminal({ input: '1\n' }, 'init', dir, ...MODE_LARGE);
    assertExitCode(result, 1);
    assert.doesNotMatch(result.stdout, /どうしますか\?/);
    assert.match(result.stderr, /settings\.json \(JSONとして読めません\)/);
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
