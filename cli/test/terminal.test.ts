// 端末の機能を調べ、出力を飾る処理(cli/src/lib/terminal.ts)のテスト
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canDrawSymbols, createDecorator, detectColorMode } from '../src/lib/terminal.ts';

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

test('端末が使える色の数を、1677 万色・256 色・色なしに分ける', () => {
  assert.equal(detectColorMode({ getColorDepth: () => 24 }), 'truecolor');
  assert.equal(detectColorMode({ getColorDepth: () => 8 }), 'ansi256');
  assert.equal(detectColorMode({ getColorDepth: () => 4 }), 'none');
  assert.equal(detectColorMode({}), 'none');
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
