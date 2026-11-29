// karura CLI のテストで共通に使う道具。テストのファイルではないため、npm test の対象(*.test.js)には含めない
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after } from 'node:test';
import { PACKAGE_ROOT } from '../lib/init.js';

const KARURA_BIN = path.join(PACKAGE_ROOT, 'cli', 'bin', 'karura.js');

// ロゴの最後の行にあるキャッチコピー。出力に含まれていれば、ロゴを表示したと分かる
export const TAGLINE = /Enterprise AI-Driven Development Framework/;
// 導入先にもともとある、KARURA のものと内容の違う CLAUDE.md
export const OWN_CLAUDE_MD = '# 既存の規約\n';

// Windows ではシンボリックリンクの作成やファイルの権限の扱いが異なるため対象外にする
export const skipOnWindows = { skip: process.platform === 'win32' };
// root は権限に関係なく書き込めるため、権限のテストは対象外にする
export const skipOnWindowsOrRoot = { skip: process.platform === 'win32' || process.getuid?.() === 0 };

// テストで作るフォルダは、すべてこの下に作り、終わったら消す
const TEST_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'karura-test-'));
after(() => fs.rmSync(TEST_ROOT, { recursive: true, force: true }));
let tempDirCount = 0;
export const makeTempDir = () => fs.mkdtempSync(path.join(TEST_ROOT, `${tempDirCount++}-`));

export function writeFile(dir, relativePath, content) {
  fs.mkdirSync(path.dirname(path.join(dir, relativePath)), { recursive: true });
  fs.writeFileSync(path.join(dir, relativePath), content);
}

/** files({ 相対パス: 内容 })を置いた導入先を作る */
export function makeProject(files = {}) {
  const dir = makeTempDir();
  for (const [relativePath, content] of Object.entries(files)) writeFile(dir, relativePath, content);
  return dir;
}

export const readFile = (dir, relativePath) => fs.readFileSync(path.join(dir, relativePath));
export const readText = (dir, relativePath) => readFile(dir, relativePath).toString('utf8');
export const readJson = (dir, relativePath) => JSON.parse(readText(dir, relativePath));
export const exists = (dir, relativePath) => fs.existsSync(path.join(dir, relativePath));

/** 導入先のファイルが、KARURA に同梱しているファイル(karuraPath)と同じ内容か */
export const isKaruraFile = (dir, relativePath, karuraPath = relativePath) =>
  readFile(dir, relativePath).equals(readFile(PACKAGE_ROOT, karuraPath));

/** ホームフォルダを homeDir とみなす環境変数 */
export const homeEnv = (homeDir) => ({ ...process.env, HOME: homeDir, USERPROFILE: homeDir });

/** 終了コードを確かめる。違ったときは、原因が分かるよう出力も示す */
export function assertExitCode(result, expected) {
  assert.equal(result.status, expected, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
}

/** karura を動かす。出力はパイプに渡るので、端末でないときの動きになる */
export const runKarura = (...args) => runKaruraWith({}, ...args);
export const runKaruraWith = (spawnOptions, ...args) =>
  spawnSync(process.execPath, [KARURA_BIN, ...args], { encoding: 'utf8', ...spawnOptions });

// 入出力を端末とみなして karura を動かすための、node の引数と環境変数。
// ロゴの表示や、利用者に尋ねる動きを確かめるために使う。アニメーションは止め、ロゴを 1 回で書き出させる
const PRETEND_TERMINAL = [
  'Object.assign(process.stdin, { isTTY: true });',
  'Object.assign(process.stdout, { isTTY: true, columns: 120, getColorDepth: () => 24 });',
].join('');
const inTerminal = (args, env = process.env) => ({
  nodeArgs: ['--import', `data:text/javascript,${encodeURIComponent(PRETEND_TERMINAL)}`, KARURA_BIN, ...args],
  env: { ...env, KARURA_NO_ANIMATION: '1' },
});

/** 入出力を端末とみなして karura を動かす。利用者の答えは spawnOptions.input で渡す */
export function runKaruraInTerminal(spawnOptions, ...args) {
  const { nodeArgs, env } = inTerminal(args, spawnOptions.env);
  return spawnSync(process.execPath, nodeArgs, { encoding: 'utf8', ...spawnOptions, env });
}

/**
 * 入出力を端末とみなして karura を動かし、終わるのを待たずに返す。入力は閉じないので、
 * Esc のように、入力が終わる前に送ったキーの動きを確かめられる。
 */
export function spawnKaruraInTerminal(...args) {
  const { nodeArgs, env } = inTerminal(args);
  return spawn(process.execPath, nodeArgs, { env });
}
