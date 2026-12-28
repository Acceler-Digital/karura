// karura init の冒頭に表示するロゴ(cli/src/terminal/banner.ts)のテスト
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { VERSION } from '../../src/composition/package-info.ts';
import { chooseLogo, readLogos, showBanner, type BannerStream } from '../../src/terminal/banner.ts';

// write に渡された文字列を記録する、端末の代わり
const fakeTerminal = (properties: Omit<BannerStream, 'write'>) => {
  const written: string[] = [];
  return { written, write: (text: string) => written.push(text), ...properties };
};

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
