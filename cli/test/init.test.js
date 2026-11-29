import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import {
  animationFrames,
  chooseLogo,
  colorizeLogo,
  playAnimation,
  readLogos,
  shouldAnimate,
  showBanner,
} from '../lib/banner.js';
import { MANIFEST_FILE, PACKAGE_ROOT, VERSION, addMissing, listFilesToCopy, toKaruraCopyPath } from '../lib/init.js';
import { canDrawSymbols, createDecorator, detectColorMode } from '../lib/terminal.js';

const KARURA_BIN = path.join(PACKAGE_ROOT, 'cli', 'bin', 'karura.js');
const TEST_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'karura-test-'));
after(() => fs.rmSync(TEST_ROOT, { recursive: true, force: true }));

let tempDirCount = 0;
const makeTempDir = () => fs.mkdtempSync(path.join(TEST_ROOT, `${tempDirCount++}-`));
const runKarura = (...args) => runKaruraWith({}, ...args);
const runKaruraWith = (spawnOptions, ...args) =>
  spawnSync(process.execPath, [KARURA_BIN, ...args], { encoding: 'utf8', ...spawnOptions });
// 入出力を端末とみなして karura を動かす。ロゴの表示や、利用者に尋ねる動きを確かめるために使う。
// 答えは spawnOptions.input で渡す。アニメーションは止め、ロゴを 1 回で書き出させる
const PRETEND_TERMINAL = [
  'Object.assign(process.stdin, { isTTY: true });',
  'Object.assign(process.stdout, { isTTY: true, columns: 120, getColorDepth: () => 24 });',
].join('');
const inTerminalArgs = (args) => ['--import', `data:text/javascript,${encodeURIComponent(PRETEND_TERMINAL)}`, KARURA_BIN, ...args];
const runKaruraInTerminal = (spawnOptions, ...args) =>
  spawnSync(process.execPath, inTerminalArgs(args), {
    encoding: 'utf8',
    ...spawnOptions,
    env: { ...(spawnOptions.env ?? process.env), KARURA_NO_ANIMATION: '1' },
  });
const readFile = (dir, relativePath) => fs.readFileSync(path.join(dir, relativePath));
const writeFile = (dir, relativePath, content) => {
  fs.mkdirSync(path.dirname(path.join(dir, relativePath)), { recursive: true });
  fs.writeFileSync(path.join(dir, relativePath), content);
};
const readSettings = (dir) => JSON.parse(readFile(dir, '.claude/settings.json').toString('utf8'));
const KARURA_SETTINGS = readSettings(PACKAGE_ROOT);

// Windows ではシンボリックリンクの作成やファイルの権限の扱いが異なるため対象外にする
const skipOnWindows = { skip: process.platform === 'win32' };
// root は権限に関係なく書き込めるため、権限のテストは対象外にする
const skipOnWindowsOrRoot = { skip: process.platform === 'win32' || process.getuid?.() === 0 };

test('コピー対象に必要なファイルが含まれる', () => {
  const files = listFilesToCopy();
  for (const expected of [
    'CLAUDE.md',
    '.claude/settings.json',
    '.claude/skills/d1-business-requirement-document/SKILL.md',
    'scripts/check-markers.sh',
    'docs/D0.project-management/artifact-flow.md',
  ]) {
    assert.ok(files.includes(expected), expected);
  }
  assert.ok(files.every((file) => !file.startsWith('cli/')), 'CLI 自身はコピーしない');
});

test('空のディレクトリに全ファイルを作成し、導入記録を書く', () => {
  const dir = makeTempDir();
  const result = runKarura('init', dir);
  assert.equal(result.status, 0, result.stderr);

  const manifest = JSON.parse(readFile(dir, MANIFEST_FILE).toString('utf8'));
  assert.equal(manifest.karuraVersion, VERSION);
  assert.deepEqual(Object.keys(manifest.files), listFilesToCopy());
  for (const file of listFilesToCopy()) {
    const content = readFile(dir, file);
    assert.ok(content.equals(readFile(PACKAGE_ROOT, file)), file);
    assert.equal(manifest.files[file], createHash('sha256').update(content).digest('hex'), file);
  }
  if (process.platform !== 'win32') {
    assert.ok(fs.statSync(path.join(dir, 'scripts/check-markers.sh')).mode & 0o100);
  }
});

test('導入すると次の手順を表示し、ファイル数は表示しない', () => {
  const dir = makeTempDir();
  const result = runKaruraWith({ cwd: dir }, 'init');
  assert.equal(result.status, 0, result.stderr);
  // 出力が端末でないため、ロゴは表示しない
  assert.doesNotMatch(result.stdout, /Enterprise AI-Driven Development Framework/);
  assert.match(result.stdout, /^ {7}claude$/m);
  assert.match(result.stdout, /^ {7}\/d1-business-requirement-document$/m);
  // 導入先がカレントディレクトリなら、移動のコマンドは出さない
  assert.doesNotMatch(result.stdout, /^ +cd /m);
  assert.doesNotMatch(result.stdout, /\d+ files?/);
});

test('導入先がカレントディレクトリと違えば、移動のコマンドも示す', () => {
  const root = makeTempDir();
  const result = runKaruraWith({ cwd: root }, 'init', path.join('my project', 'app'));
  assert.equal(result.status, 0, result.stderr);
  assert.ok(result.stdout.includes(`       cd "${path.join('my project', 'app')}"\n       claude\n`));
});

test('存在しないディレクトリを指定すると作成する', () => {
  const dir = path.join(makeTempDir(), 'new', 'project');
  assert.equal(runKarura('init', dir).status, 0);
  assert.ok(fs.existsSync(path.join(dir, 'CLAUDE.md')));
});

test('--dry-run は何も書き込まない', () => {
  const dir = makeTempDir();
  const result = runKarura('init', dir, '--dry-run');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /create +CLAUDE\.md/);
  assert.match(result.stdout, /Dry run: nothing was written/);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('内容が異なる既存ファイルがあると、何も書き込まずに終了コード 1 で止まる', () => {
  const dir = makeTempDir();
  writeFile(dir, 'CLAUDE.md', '# 既存の規約\n');
  const result = runKarura('init', dir);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /CLAUDE\.md \(differs from the existing file\)/);
  assert.match(result.stderr, /run again with --force/);
  assert.equal(readFile(dir, 'CLAUDE.md').toString('utf8'), '# 既存の規約\n');
  assert.deepEqual(fs.readdirSync(dir), ['CLAUDE.md']);
});

test('--dry-run でも衝突があれば終了コード 1 を返す', () => {
  const dir = makeTempDir();
  writeFile(dir, 'CLAUDE.md', '# 既存の規約\n');
  const result = runKarura('init', dir, '--dry-run');
  assert.equal(result.status, 1);
  assert.match(result.stdout, /conflict +CLAUDE\.md/);
});

test('--force は内容が異なる既存ファイルを上書きする', () => {
  const dir = makeTempDir();
  writeFile(dir, 'CLAUDE.md', '# 既存の規約\n');
  const result = runKarura('init', dir, '--force');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /overwritten +CLAUDE\.md/);
  assert.ok(readFile(dir, 'CLAUDE.md').equals(readFile(PACKAGE_ROOT, 'CLAUDE.md')));
});

test('同じ内容の既存ファイルは衝突にせず、再実行できる', () => {
  const dir = makeTempDir();
  const first = runKarura('init', dir);
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /^KARURA is ready!\n {3}Installed into /m);
  // 書き込むものがなければ、導入済みであることを伝える
  const second = runKarura('init', dir);
  assert.equal(second.status, 0, second.stderr);
  assert.match(second.stdout, /^KARURA is already installed\n {3}Nothing to change in /m);
  assert.doesNotMatch(second.stdout, /KARURA is ready!/);
  assert.match(second.stdout, /^ {7}\/d1-business-requirement-document$/m);
});

test('ファイルの位置にディレクトリがあると、--force を付けても止まる', () => {
  const dir = makeTempDir();
  fs.mkdirSync(path.join(dir, 'CLAUDE.md'));
  const result = runKarura('init', dir, '--force');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /CLAUDE\.md \(not a regular file\)/);
  assert.match(result.stderr, /cannot be written even with --force/);
});

test('シンボリックリンクのファイルは、--force を付けてもたどらずに止まる', skipOnWindows, () => {
  const root = makeTempDir();
  const dir = path.join(root, 'project');
  const outsideFile = path.join(root, 'important.txt');
  fs.writeFileSync(outsideFile, '大事なファイル\n');
  fs.mkdirSync(path.join(dir, '.karura'), { recursive: true });
  fs.symlinkSync(outsideFile, path.join(dir, MANIFEST_FILE));

  for (const extraArgs of [[], ['--force']]) {
    const result = runKarura('init', dir, ...extraArgs);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /\.karura\/manifest\.json \(\.karura\/manifest\.json is a symbolic link\)/);
  }
  assert.equal(fs.readFileSync(outsideFile, 'utf8'), '大事なファイル\n');
  assert.deepEqual(fs.readdirSync(dir), ['.karura']);
});

test('シンボリックリンクのフォルダは、たどらずに止まる', skipOnWindows, () => {
  const root = makeTempDir();
  const dir = path.join(root, 'project');
  const outsideDir = path.join(root, 'outside');
  fs.mkdirSync(dir);
  fs.mkdirSync(outsideDir);
  fs.symlinkSync(outsideDir, path.join(dir, 'scripts'));

  const result = runKarura('init', dir);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /scripts\/check-markers\.sh \(scripts is a symbolic link\)/);
  assert.deepEqual(fs.readdirSync(outsideDir), []);
  assert.deepEqual(fs.readdirSync(dir), ['scripts']);
});

test('途中のパスにファイルがあると、何も書き込まずに止まる', () => {
  const dir = makeTempDir();
  writeFile(dir, 'scripts', 'not a directory\n');
  const result = runKarura('init', dir, '--force');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /scripts\/check-markers\.sh \(scripts is not a directory\)/);
  assert.deepEqual(fs.readdirSync(dir), ['scripts']);
});

test('addMissing は既存の値を残し、足りないキーと配列の要素だけを足す', () => {
  const userHook = { matcher: 'Bash', hooks: [{ type: 'command', command: 'echo user' }] };
  const karuraHook = { matcher: 'Write', hooks: [{ type: 'command', command: 'echo karura' }] };
  const existing = { model: 'opus', permissions: { allow: ['A'], deny: ['X'] }, hooks: { PostToolUse: [userHook] } };
  const additions = {
    model: 'sonnet',
    permissions: { allow: ['A', 'B'] },
    hooks: { PostToolUse: [karuraHook], Stop: [karuraHook] },
  };
  assert.deepEqual(addMissing(existing, additions), {
    model: 'opus',
    permissions: { allow: ['A', 'B'], deny: ['X'] },
    hooks: { PostToolUse: [userHook, karuraHook], Stop: [karuraHook] },
  });
});

test('既存の settings.json は、導入先の設定を残したまま KARURA の設定を足す', () => {
  const dir = makeTempDir();
  const existingSettings = { model: 'opus', permissions: { deny: ['Bash(rm:*)'] } };
  writeFile(dir, '.claude/settings.json', JSON.stringify(existingSettings));
  const result = runKarura('init', dir);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /merged +\.claude\/settings\.json/);
  assert.deepEqual(readSettings(dir), addMissing(existingSettings, KARURA_SETTINGS));
});

test('KARURA の設定をすでに含む settings.json は書き換えない', () => {
  const dir = makeTempDir();
  const existingText = `${JSON.stringify({ ...KARURA_SETTINGS, model: 'opus' })}\n`;
  writeFile(dir, '.claude/settings.json', existingText);
  assert.equal(runKarura('init', dir).status, 0);
  assert.equal(readFile(dir, '.claude/settings.json').toString('utf8'), existingText);
});

test('JSON として読めない settings.json は、--force を付けても上書きしない', () => {
  const dir = makeTempDir();
  writeFile(dir, '.claude/settings.json', '{ invalid');
  for (const extraArgs of [[], ['--force']]) {
    const result = runKarura('init', dir, ...extraArgs);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /settings\.json \(not valid JSON\)/);
  }
  assert.equal(readFile(dir, '.claude/settings.json').toString('utf8'), '{ invalid');
});

test('先頭に BOM がある settings.json も読んで統合する', () => {
  const dir = makeTempDir();
  const existingSettings = { permissions: { deny: ['Bash(rm:*)'] } };
  writeFile(dir, '.claude/settings.json', `\uFEFF${JSON.stringify(existingSettings)}`);
  const result = runKarura('init', dir);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readSettings(dir), addMissing(existingSettings, KARURA_SETTINGS));
});

test('ハードリンクのファイルは、--force を付けても書き込まずに止まる', () => {
  const root = makeTempDir();
  const dir = path.join(root, 'project');
  const outsideFile = path.join(root, 'important.txt');
  fs.mkdirSync(dir);
  fs.writeFileSync(outsideFile, '大事なファイル\n');
  fs.linkSync(outsideFile, path.join(dir, 'CLAUDE.md'));

  const result = runKarura('init', dir, '--force');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /CLAUDE\.md \(hard-linked to another file\)/);
  assert.equal(fs.readFileSync(outsideFile, 'utf8'), '大事なファイル\n');
});

test('上書きしたスクリプトの実行権限は、読める人にだけ付ける', skipOnWindows, () => {
  const dir = makeTempDir();
  writeFile(dir, 'scripts/check-markers.sh', 'echo old\n');
  fs.chmodSync(path.join(dir, 'scripts/check-markers.sh'), 0o600);
  const result = runKarura('init', dir, '--force');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.statSync(path.join(dir, 'scripts/check-markers.sh')).mode & 0o777, 0o700);
});

test('書き込む権限のないフォルダがあると、何も書き込まずに止まる', skipOnWindowsOrRoot, () => {
  const dir = makeTempDir();
  const readOnlyDir = path.join(dir, 'scripts');
  fs.mkdirSync(readOnlyDir, { mode: 0o555 });
  try {
    const result = runKarura('init', dir);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /scripts\/check-markers\.sh \(no write permission for scripts\)/);
    assert.deepEqual(fs.readdirSync(dir), ['scripts']);
  } finally {
    fs.chmodSync(readOnlyDir, 0o755);
  }
});

test('ホームフォルダには導入しない', () => {
  const homeDir = makeTempDir();
  const env = { ...process.env, HOME: homeDir, USERPROFILE: homeDir };
  for (const [spawnOptions, args] of [[{ env }, ['init', homeDir]], [{ env, cwd: homeDir }, ['init']]]) {
    const result = runKaruraWith(spawnOptions, ...args);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /cannot be installed into your home directory/);
  }
  assert.deepEqual(fs.readdirSync(homeDir), []);
});

const TAGLINE = /Enterprise AI-Driven Development Framework/;

test('導入済みのフォルダで再実行したときは、ロゴを表示しない', () => {
  const dir = makeTempDir();
  const first = runKaruraInTerminal({}, 'init', dir);
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, TAGLINE);

  const rerun = runKaruraInTerminal({}, 'init', dir);
  assert.equal(rerun.status, 0, rerun.stderr);
  assert.doesNotMatch(rerun.stdout, TAGLINE);
  // 導入後に編集したファイルの扱いを選んで導入しても、ロゴは表示しない
  writeFile(dir, 'CLAUDE.md', '# 編集した規約\n');
  const afterEdit = runKaruraInTerminal({ input: '1\n' }, 'init', dir);
  assert.equal(afterEdit.status, 0, afterEdit.stderr);
  assert.doesNotMatch(afterEdit.stdout, TAGLINE);
});

test('導入できないときは、ロゴを表示しない', () => {
  const tagline = TAGLINE;
  // 導入できるときは、ロゴを表示する
  const installed = runKaruraInTerminal({}, 'init', makeTempDir());
  assert.equal(installed.status, 0, installed.stderr);
  assert.match(installed.stdout, tagline);

  const homeDir = makeTempDir();
  const home = runKaruraInTerminal({ env: { ...process.env, HOME: homeDir, USERPROFILE: homeDir } }, 'init', homeDir);
  assert.equal(home.status, 1);
  assert.doesNotMatch(home.stdout, tagline);

  const dir = makeTempDir();
  writeFile(dir, 'CLAUDE.md', '# 既存の規約\n');
  // 衝突して、キャンセルを選んだとき
  for (const args of [['init', dir], ['init', dir, '--dry-run']]) {
    const conflicted = runKaruraInTerminal({ input: '3\n' }, ...args);
    assert.equal(conflicted.status, 1, args.join(' '));
    assert.doesNotMatch(conflicted.stdout, tagline, args.join(' '));
  }
});

test('KARURA の版を別名で置くときは、拡張子の前に .karura を入れる', () => {
  assert.equal(toKaruraCopyPath('CLAUDE.md'), 'CLAUDE.karura.md');
  assert.equal(toKaruraCopyPath('.claude/skills/d1-actor-list/SKILL.md'), '.claude/skills/d1-actor-list/SKILL.karura.md');
  assert.equal(toKaruraCopyPath('scripts/check-markers.sh'), 'scripts/check-markers.karura.sh');
  assert.equal(toKaruraCopyPath('.gitignore'), '.gitignore.karura');
});

// 内容の違う CLAUDE.md がある導入先を作る
const makeDirWithOwnClaudeMd = () => {
  const dir = makeTempDir();
  writeFile(dir, 'CLAUDE.md', '# 既存の規約\n');
  return dir;
};
const readManifest = (dir) => JSON.parse(readFile(dir, MANIFEST_FILE).toString('utf8'));

test('内容の違う既存のファイルがあると、どうするかを尋ねる', () => {
  const result = runKaruraInTerminal({ input: '3\n' }, 'init', makeDirWithOwnClaudeMd());
  assert.match(result.stdout, /already exist and differ from KARURA's versions:\n\n {2}CLAUDE\.md\n/);
  assert.match(result.stdout, /1\) Keep your files.*CLAUDE\.karura\.md/);
  assert.match(result.stdout, /2\) Overwrite your files/);
  assert.match(result.stdout, /3\) Cancel/);
});

test('既存のファイルを残すと選ぶと、KARURA の版を別名で置き、まとめる手順を示す', () => {
  const dir = makeDirWithOwnClaudeMd();
  const result = runKaruraInTerminal({ input: '1\n' }, 'init', dir);
  assert.equal(result.status, 0, result.stderr);
  // 初めて導入するので、ロゴを表示する
  assert.match(result.stdout, TAGLINE);
  assert.equal(readFile(dir, 'CLAUDE.md').toString('utf8'), '# 既存の規約\n');
  assert.ok(readFile(dir, 'CLAUDE.karura.md').equals(readFile(PACKAGE_ROOT, 'CLAUDE.md')));
  assert.ok(fs.existsSync(path.join(dir, '.claude/settings.json')), 'ほかのファイルは導入する');
  assert.match(result.stdout, /Merge KARURA's versions into your files/);
  assert.match(result.stdout, /^ {7}CLAUDE\.karura\.md {2}-> {2}CLAUDE\.md$/m);
  // 導入記録には、KARURA が書いたファイルだけを残す
  const manifest = readManifest(dir);
  assert.ok(Object.hasOwn(manifest.files, 'CLAUDE.karura.md'));
  assert.ok(!Object.hasOwn(manifest.files, 'CLAUDE.md'));

  // まとめる前に再実行しても、同じことを尋ね、まとめる手順を示し続ける
  const rerun = runKaruraInTerminal({ input: '1\n' }, 'init', dir);
  assert.equal(rerun.status, 0, rerun.stderr);
  assert.match(rerun.stdout, /KARURA is already installed/);
  assert.match(rerun.stdout, /^ {7}CLAUDE\.karura\.md {2}-> {2}CLAUDE\.md$/m);
});

test('上書きすると選ぶと、既存のファイルを KARURA の版で上書きする', () => {
  const dir = makeDirWithOwnClaudeMd();
  const result = runKaruraInTerminal({ input: '2\n' }, 'init', dir);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(readFile(dir, 'CLAUDE.md').equals(readFile(PACKAGE_ROOT, 'CLAUDE.md')));
  assert.ok(!fs.existsSync(path.join(dir, 'CLAUDE.karura.md')));
  assert.match(result.stdout, /overwritten +CLAUDE\.md/);
});

test('キャンセルすると、何も書き込まずに終了コード 1 で止まる', () => {
  // 3 を選ぶ・Enter だけ・入力の終わり(Ctrl+D)は、いずれもキャンセル
  for (const input of ['3\n', '\n', '']) {
    const dir = makeDirWithOwnClaudeMd();
    const result = runKaruraInTerminal({ input }, 'init', dir);
    assert.equal(result.status, 1, JSON.stringify(input));
    assert.match(result.stdout, /Canceled\. Nothing was changed\./, JSON.stringify(input));
    assert.deepEqual(fs.readdirSync(dir), ['CLAUDE.md'], JSON.stringify(input));
  }
});

test('Esc を押すと、キャンセルする', async () => {
  const dir = makeDirWithOwnClaudeMd();
  const child = spawn(process.execPath, inTerminalArgs(['init', dir]), {
    env: { ...process.env, KARURA_NO_ANIMATION: '1' },
  });
  let stdout = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => {
    const isFirstPrompt = !stdout.includes('Select an option') && chunk.includes('Select an option');
    stdout += chunk;
    // 尋ねられたら Esc だけを送る。入力は閉じないので、Esc で抜けなければ止まったままになる
    if (isFirstPrompt) child.stdin.write('\x1b');
  });
  const timer = setTimeout(() => child.kill(), 5000);
  const status = await new Promise((resolve) => child.on('close', resolve));
  clearTimeout(timer);
  assert.equal(status, 1, stdout);
  assert.match(stdout, /Canceled\. Nothing was changed\./);
  assert.deepEqual(fs.readdirSync(dir), ['CLAUDE.md']);
});

test('選択肢にない答えなら、尋ね直す', () => {
  const dir = makeDirWithOwnClaudeMd();
  const result = runKaruraInTerminal({ input: 'x\n1\n' }, 'init', dir);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Please enter 1, 2, or 3\./);
  assert.ok(fs.existsSync(path.join(dir, 'CLAUDE.karura.md')));
});

test('上書きしても解消できない衝突があるときは、尋ねずに止める', () => {
  const dir = makeDirWithOwnClaudeMd();
  writeFile(dir, '.claude/settings.json', '{ 壊れた JSON');
  const result = runKaruraInTerminal({ input: '1\n' }, 'init', dir);
  assert.equal(result.status, 1);
  assert.doesNotMatch(result.stdout, /How do you want to handle them\?/);
  assert.match(result.stderr, /settings\.json \(not valid JSON\)/);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['.claude', 'CLAUDE.md']);
});

test('記号は、崩さずに表示できる端末でだけ使う', () => {
  assert.equal(canDrawSymbols({ platform: 'darwin', env: { TERM: 'xterm-256color', LANG: 'ja_JP.UTF-8' } }), true);
  assert.equal(canDrawSymbols({ platform: 'linux', env: { LC_ALL: 'C.utf8', LANG: 'C' } }), true);
  assert.equal(canDrawSymbols({ platform: 'darwin', env: { TERM: 'xterm-256color' } }), false);
  assert.equal(canDrawSymbols({ platform: 'linux', env: { LANG: 'ja_JP.eucJP' } }), false);
  assert.equal(canDrawSymbols({ platform: 'linux', env: { TERM: 'linux', LANG: 'C.UTF-8' } }), false);
  assert.equal(canDrawSymbols({ platform: 'linux', env: { TERM: 'dumb', LANG: 'C.UTF-8' } }), false);
  assert.equal(canDrawSymbols({ platform: 'win32', env: {} }), false);
  assert.equal(canDrawSymbols({ platform: 'win32', env: { WT_SESSION: 'id' } }), true);
  assert.equal(canDrawSymbols({ platform: 'win32', env: { TERM_PROGRAM: 'vscode' } }), true);
});

test('ロゴは、表示できるもののうち端末の幅に収まる最大のものを選ぶ', () => {
  const wide = { fileName: 'logo-wide.txt', width: 110, asciiOnly: false };
  const standard = { fileName: 'logo.txt', width: 77, asciiOnly: false };
  const ascii = { fileName: 'logo-ascii.txt', width: 77, asciiOnly: true };
  const logos = [ascii, standard, wide];
  assert.equal(chooseLogo(logos, { columns: 200, symbols: true }), wide);
  assert.equal(chooseLogo(logos, { columns: 110, symbols: true }), wide);
  assert.equal(chooseLogo(logos, { columns: 109, symbols: true }), standard);
  assert.equal(chooseLogo(logos, { columns: 200, symbols: false }), ascii);
  assert.equal(chooseLogo(logos, { columns: 76, symbols: true }), null);
});

test('端末に合わせて、絵文字と色で出力を飾る', () => {
  const macTerminal = { platform: 'darwin', env: { LANG: 'ja_JP.UTF-8' } };
  const plain = createDecorator({ isTTY: false }, macTerminal);
  assert.equal(plain.emoji('\u{1F389}'), '');
  assert.equal(plain.bold('text'), 'text');
  assert.equal(plain.accent('text'), 'text');
  assert.equal(plain.command('claude'), 'claude');

  const colorful = createDecorator({ isTTY: true, getColorDepth: () => 24 }, macTerminal);
  assert.equal(colorful.emoji('\u{1F389}'), '\u{1F389} ');
  assert.equal(colorful.bold('text'), '\x1b[1mtext\x1b[22m');
  assert.equal(colorful.accent('text'), '\x1b[38;2;180;110;85mtext\x1b[39m');
  assert.equal(colorful.command('claude'), '\x1b[36mclaude\x1b[39m');

  // 絵文字が崩れる Windows の従来のコンソールでは、色だけ付ける
  const legacyConsole = createDecorator({ isTTY: true, getColorDepth: () => 24 }, { platform: 'win32', env: {} });
  assert.equal(legacyConsole.emoji('\u{1F389}'), '');
  assert.equal(legacyConsole.bold('text'), '\x1b[1mtext\x1b[22m');
});

// write に渡された文字列を記録する、端末の代わり
const fakeTerminal = (properties) => {
  const written = [];
  return { written, write: (text) => written.push(text), ...properties };
};
const stripAnsi = (text) => text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');

test('出力が端末でなければ、ロゴを表示しない', async () => {
  const stream = fakeTerminal({ isTTY: false });
  await showBanner(VERSION, stream);
  assert.deepEqual(stream.written, []);
});

test('どのロゴも収まらない狭い端末では、名前とキャッチコピーだけを表示する', async () => {
  const stream = fakeTerminal({ isTTY: true, columns: 40 });
  await showBanner(VERSION, stream);
  assert.equal(stream.written.join(''), `\n  KARURA  v${VERSION}\n  Enterprise AI-Driven Development Framework\n\n`);
});

test('アニメーションは、色を使えて画面に収まる端末で、止められていないときだけ行う', () => {
  const logo = { lines: Array(12).fill('##') };
  assert.equal(shouldAnimate(logo, 'truecolor', { rows: 40, env: {} }), true);
  assert.equal(shouldAnimate(logo, 'none', { rows: 40, env: {} }), false);
  assert.equal(shouldAnimate(logo, 'truecolor', { rows: 13, env: {} }), false);
  assert.equal(shouldAnimate(logo, 'truecolor', { rows: 40, env: { CI: 'true' } }), false);
  assert.equal(shouldAnimate(logo, 'truecolor', { rows: 40, env: { KARURA_NO_ANIMATION: '1' } }), false);
});

test('アニメーションはロゴを左から描き、最後のコマはアニメーションしないときと同じになる', () => {
  const logo = readLogos(VERSION).find((candidate) => candidate.fileName === 'logo.txt');
  const frames = animationFrames(logo, 'truecolor');
  assert.deepEqual(frames.at(-1), colorizeLogo(logo.lines, 'truecolor'));
  const visibleCount = (frame) => stripAnsi(frame.join('')).replace(/\s/g, '').length;
  assert.ok(visibleCount(frames[0]) < visibleCount(frames.at(-1)));
  for (const frame of frames) {
    assert.equal(frame.length, logo.lines.length);
    // 描きかけのコマでも、見えている文字はロゴと同じ位置にある
    frame.forEach((line, row) => {
      [...stripAnsi(line)].forEach((char, column) => {
        if (char !== ' ') assert.equal(char, logo.lines[row][column]);
      });
    });
  }
});

test('アニメーション中はカーソルを隠し、終わったら戻す', async () => {
  const stream = fakeTerminal({ isTTY: true });
  await playAnimation([['a'], ['b']], stream);
  const output = stream.written.join('');
  assert.ok(output.startsWith('\x1b[?25l'));
  assert.ok(output.endsWith('\x1b[?25h'));
  // 2 コマ目は、1 コマ目と同じ位置に描き直す
  assert.match(output, /\x1b\[1A\rb\x1b\[K/);
});

test('色を使える端末では、ロゴにグラデーションを掛け、キャッチコピーは薄く表示する', () => {
  const lines = ['  ##  ##', '  ######   Enterprise AI-Driven Development Framework  v1.0.0'];
  assert.deepEqual(colorizeLogo(lines, 'none'), lines);
  for (const colorMode of ['truecolor', 'ansi256']) {
    const colored = colorizeLogo(lines, colorMode);
    // 色を外せば元のロゴに戻る(位置がずれない)
    assert.deepEqual(colored.map(stripAnsi), lines, colorMode);
    assert.ok(colored.every((line) => line.endsWith('\x1b[0m')), colorMode);
    assert.ok(colored[1].includes('\x1b[0m\x1b[2mEnterprise AI-Driven'), colorMode);
  }
  assert.match(colorizeLogo(lines, 'truecolor')[0], /\x1b\[38;2;\d+;\d+;\d+m/);
  assert.match(colorizeLogo(lines, 'ansi256')[0], /\x1b\[38;5;\d+m/);
});

test('端末が使える色の数を、1677 万色・256 色・色なしに分ける', () => {
  assert.equal(detectColorMode({ getColorDepth: () => 24 }), 'truecolor');
  assert.equal(detectColorMode({ getColorDepth: () => 8 }), 'ansi256');
  assert.equal(detectColorMode({ getColorDepth: () => 4 }), 'none');
  assert.equal(detectColorMode({}), 'none');
});

test('同梱のロゴは、標準の 80 桁の端末ならどこでも表示できる', async () => {
  const logos = readLogos(VERSION);
  assert.ok(chooseLogo(logos, { columns: 80, symbols: false }), 'ASCII だけで 80 桁以内のロゴが要る');
  for (const logo of logos) {
    assert.ok(logo.lines.length > 0, logo.fileName);
    // タブは端末によって幅が変わり、ロゴが崩れる
    assert.ok(logo.lines.every((line) => !line.includes('\t')), logo.fileName);
    // 文字コードの読み違いで壊れた文字(U+FFFD)が混じっていない
    assert.ok(logo.lines.every((line) => !line.includes('\ufffd')), logo.fileName);
    assert.ok(logo.lines.every((line) => !line.includes('{version}')), logo.fileName);
  }
  const stream = fakeTerminal({ isTTY: true, columns: 200 });
  await showBanner(VERSION, stream, { platform: 'darwin', env: {} });
  assert.ok(stream.written.join('').includes(`v${VERSION}`));
});

test('--version はパッケージのバージョンを表示する', () => {
  const result = runKarura('--version');
  assert.equal(result.status, 0);
  assert.equal(result.stdout.trim(), VERSION);
});

test('引数なしではヘルプを表示する', () => {
  const result = runKarura();
  assert.equal(result.status, 0);
  assert.match(result.stdout, /karura init \[dir\]/);
});

test('不明なコマンド・オプションは終了コード 2 で止まる', () => {
  assert.equal(runKarura('deploy').status, 2);
  assert.equal(runKarura('init', '--bogus').status, 2);
  assert.equal(runKarura('init', 'a', 'b').status, 2);
});
