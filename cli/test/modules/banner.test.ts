// karura init の冒頭に表示するロゴ(cli/src/terminal/banner.ts)のテスト
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { VERSION } from '../../src/composition/package-info.ts';
import {
  animationFrames,
  chooseLogo,
  colorizeLogo,
  playAnimation,
  readLogos,
  shouldAnimate,
  showBanner,
  type BannerStream,
} from '../../src/terminal/banner.ts';
import type { ColorMode } from '../../src/terminal/output-style.ts';

// write に渡された文字列を記録する、端末の代わり
const fakeTerminal = (properties: Omit<BannerStream, 'write'>) => {
  const written: string[] = [];
  return { written, write: (text: string) => written.push(text), ...properties };
};
const stripAnsi = (text: string) => text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');

describe('ロゴの選び方', () => {
  test('表示できるもののうち、端末の幅に収まる最大のものを選ぶ', () => {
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

  test('同梱のロゴは、標準の 80 桁の端末ならどこでも表示できる', async () => {
    const logos = readLogos(VERSION);
    assert.ok(chooseLogo(logos, { columns: 80, symbols: false }), 'ASCII だけで 80 桁以内のロゴが要る');
    for (const logo of logos) {
      assert.ok(logo.lines.length > 0, logo.fileName);
      // タブは端末によって幅が変わり、ロゴが崩れる
      assert.ok(logo.lines.every((line) => !line.includes('\t')), logo.fileName);
      // 文字コードの読み違いで壊れた文字(U+FFFD)が混じっていない
      assert.ok(logo.lines.every((line) => !line.includes('�')), logo.fileName);
      assert.ok(logo.lines.every((line) => !line.includes('{version}')), logo.fileName);
    }
    const stream = fakeTerminal({ isTTY: true, columns: 200 });
    await showBanner(VERSION, stream, { platform: 'darwin', env: {} });
    assert.ok(stream.written.join('').includes(`v${VERSION}`));
  });

  test('出力が端末でなければ、表示しない', async () => {
    const stream = fakeTerminal({ isTTY: false });
    await showBanner(VERSION, stream);
    assert.deepEqual(stream.written, []);
  });

  test('どのロゴも収まらない狭い端末では、名前とキャッチコピーだけを表示する', async () => {
    const stream = fakeTerminal({ isTTY: true, columns: 40 });
    await showBanner(VERSION, stream);
    assert.equal(stream.written.join(''), `\n  KARURA  v${VERSION}\n  Enterprise AI-Driven Development Framework\n\n`);
  });
});

test('色を使える端末では、ロゴにグラデーションを掛け、キャッチコピーは薄く表示する', () => {
  const lines = ['  ##  ##', '  ######   Enterprise AI-Driven Development Framework  v1.0.0'];
  assert.deepEqual(colorizeLogo(lines, 'none'), lines);
  for (const colorMode of ['truecolor', 'ansi256'] satisfies ColorMode[]) {
    const colored = colorizeLogo(lines, colorMode);
    // 色を外せば元のロゴに戻る(位置がずれない)
    assert.deepEqual(colored.map(stripAnsi), lines, colorMode);
    assert.ok(colored.every((line) => line.endsWith('\x1b[0m')), colorMode);
    assert.ok(colored[1]?.includes('\x1b[0m\x1b[2mEnterprise AI-Driven'), colorMode);
  }
  assert.match(colorizeLogo(lines, 'truecolor')[0] ?? '', /\x1b\[38;2;\d+;\d+;\d+m/);
  assert.match(colorizeLogo(lines, 'ansi256')[0] ?? '', /\x1b\[38;5;\d+m/);
});

describe('アニメーション', () => {
  test('色を使えて画面に収まる端末で、止められていないときだけ行う', () => {
    const logo = { lines: Array(12).fill('##') };
    assert.equal(shouldAnimate(logo, 'truecolor', { rows: 40, env: {} }), true);
    assert.equal(shouldAnimate(logo, 'none', { rows: 40, env: {} }), false);
    assert.equal(shouldAnimate(logo, 'truecolor', { rows: 13, env: {} }), false);
    assert.equal(shouldAnimate(logo, 'truecolor', { rows: 40, env: { CI: 'true' } }), false);
    assert.equal(shouldAnimate(logo, 'truecolor', { rows: 40, env: { KARURA_NO_ANIMATION: '1' } }), false);
  });

  test('ロゴを左から描き、最後のコマはアニメーションしないときと同じになる', () => {
    const logo = readLogos(VERSION).find((candidate) => candidate.fileName === 'logo.txt');
    assert.ok(logo);
    const frames = animationFrames(logo, 'truecolor');
    const [firstFrame, lastFrame] = [frames[0], frames.at(-1)];
    assert.ok(firstFrame && lastFrame);
    assert.deepEqual(lastFrame, colorizeLogo(logo.lines, 'truecolor'));
    const visibleCount = (frame: string[]) => stripAnsi(frame.join('')).replace(/\s/g, '').length;
    assert.ok(visibleCount(firstFrame) < visibleCount(lastFrame));
    for (const frame of frames) {
      assert.equal(frame.length, logo.lines.length);
      // 描きかけのコマでも、見えている文字はロゴと同じ位置にある
      frame.forEach((line, row) => {
        [...stripAnsi(line)].forEach((char, column) => {
          if (char !== ' ') assert.equal(char, logo.lines[row]?.[column]);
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
});
