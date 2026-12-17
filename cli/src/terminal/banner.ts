import fs from 'node:fs';
import {
  ANSI_RESET,
  LOGO_GRADIENT,
  canDrawSymbols,
  detectColorMode,
  foregroundColor,
  type ColorMode,
  type Environment,
  type Rgb,
  type TerminalStream,
} from './decoration.ts';

// ロゴは cli/assets/ の logo*.txt に置く。端末で表示できるもののうち、幅に収まる最大のものを選ぶ。
// - サイズ違いを足すときは、ファイルを置くだけでよい(例: 広い端末向けの logo-wide.txt)
// - ファイル中の {version} は、表示するときに KARURA のバージョンに置き換える
//
// ロゴは、ブロック文字(█ ▀ ▄)などの記号で描いた版と、ASCII だけで描いた版(logo*-ascii.txt)を、サイズごとに対で置く。
// 記号は、端末によっては崩れたり表示できなかったりする(どの端末かは decoration.ts の canDrawSymbols を参照)。
// KARURA は企業の Windows 端末での利用も想定しており、そこでは記号が崩れる従来のコンソールがまだ多く使われている。
// そうした端末でもロゴを崩さず出せるよう、どの端末でも表示できる ASCII だけの版を用意している。
//
// cli/assets/ は、このファイル(cli/src/terminal/banner.ts。ビルド後は cli/dist/terminal/banner.js)の 2 つ上にある
const ASSETS_DIR = new URL('../../assets/', import.meta.url);
const LOGO_FILE_PATTERN = /^logo.*\.txt$/;
// 端末の幅が分からないときは、昔からの標準の 80 桁とみなす
const DEFAULT_COLUMNS = 80;

// ロゴの各ファイルに書いているキャッチコピー。ロゴの中から見つけて、グラデーションを掛けずに薄く表示する
const TAGLINE = 'Enterprise AI-Driven Development Framework';
// ロゴに掛けるグラデーションの色は、decoration.ts の LOGO_GRADIENT で定める。
// グラデーションの進み具合のうち、横方向が占める割合(残りは縦方向)
const HORIZONTAL_WEIGHT = 0.8;
const ANSI_DIM = '\x1b[2m';
// 端末の高さが分からないときは、昔からの標準の 24 行とみなす
const DEFAULT_ROWS = 24;

// アニメーションは 3 段階で、全体で約 0.65 秒
// 1. 光の帯が左から右へ走って、ロゴを描き切る
const DRAW_DURATION_MS = 300;
// 2. 光の帯がロゴを抜け、グラデーションの色に落ち着く
const SETTLE_DURATION_MS = 200;
// 3. キャッチコピーを打ち出す
const TAGLINE_DURATION_MS = 150;
// 1 コマの表示時間(約 30 コマ/秒)
const FRAME_INTERVAL_MS = 33;
// 光の帯の幅(桁)と、傾き(1 行下がるごとに遅れる桁数)
const GLOW_WIDTH = 16;
const SWEEP_SLANT = 2;
const HIDE_CURSOR = '\x1b[?25l';
const SHOW_CURSOR = '\x1b[?25h';
// 1 コマをまとめて描かせる指示(synchronized output)。対応していない端末は無視する
const SYNCHRONIZED_START = '\x1b[?2026h';
const SYNCHRONIZED_END = '\x1b[?2026l';

export interface Logo {
  fileName: string;
  lines: string[];
  /** 最も長い行の文字数 */
  width: number;
  /** ASCII だけで描いているか */
  asciiOnly: boolean;
}

/** アニメーションの途中の 1 コマの描き具合。省いた項目は、描き終えた状態になる */
export interface Frame {
  /** 光の帯の先頭の桁。これより右はまだ描かない */
  sweepFront?: number;
  /** キャッチコピーを先頭から何文字まで表示するか */
  taglineLength?: number;
}

/** ロゴを書き出す先。テストでは、端末の代わりを渡す */
export interface BannerStream extends TerminalStream {
  columns?: number;
  rows?: number;
  write(text: string): unknown;
}

function trimBlankLines(lines: string[]): string[] {
  const isBlank = (line: string) => line.trim() === '';
  const start = lines.findIndex((line) => !isBlank(line));
  const end = lines.findLastIndex((line) => !isBlank(line));
  return start === -1 ? [] : lines.slice(start, end + 1);
}

/** cli/assets/ の logo*.txt をすべて読む。{version} を version に置き換え、前後の空行を取り除く */
export function readLogos(version: string): Logo[] {
  const fileNames = fs.readdirSync(ASSETS_DIR).filter((fileName) => LOGO_FILE_PATTERN.test(fileName));
  return fileNames.map((fileName) => {
    let text = fs.readFileSync(new URL(fileName, ASSETS_DIR), 'utf8');
    // エディタが先頭に付けることがある BOM は、幅の計算を狂わせるため取り除く
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    // Windows で改行が CRLF になっていても、同じ行に分ける
    const lines = trimBlankLines(text.replaceAll('{version}', version).split(/\r?\n/));
    return {
      fileName,
      lines,
      width: Math.max(0, ...lines.map((line) => line.length)),
      asciiOnly: /^[\x00-\x7f]*$/.test(text),
    };
  });
}

/** 表示できるロゴのうち、幅に収まる最大のものを返す。収まるものがなければ null を返す */
export function chooseLogo<T extends Pick<Logo, 'width' | 'asciiOnly'>>(
  logos: readonly T[],
  { columns, symbols }: { columns: number; symbols: boolean },
): T | null {
  const candidates = logos.filter((logo) => (symbols || logo.asciiOnly) && logo.width <= columns);
  // 幅が同じなら、記号を使った方を選ぶ
  candidates.sort((a, b) => b.width - a.width || Number(a.asciiOnly) - Number(b.asciiOnly));
  return candidates[0] ?? null;
}

// グラデーション上の位置 position(0〜1)の色を返す
function gradientColorAt(position: number): Rgb {
  const scaled = Math.min(1, Math.max(0, position)) * (LOGO_GRADIENT.length - 1);
  const index = Math.min(Math.floor(scaled), LOGO_GRADIENT.length - 2);
  // index は 0〜(色の数 - 2)に収まるので、両隣の色は必ずある
  const [fromRed, fromGreen, fromBlue] = LOGO_GRADIENT[index]!;
  const [toRed, toGreen, toBlue] = LOGO_GRADIENT[index + 1]!;
  const mix = (from: number, to: number) => Math.round(from + (to - from) * (scaled - index));
  return [mix(fromRed, toRed), mix(fromGreen, toGreen), mix(fromBlue, toBlue)];
}

// 光の帯に近いほど、色を白に寄せて明るくする。glow は 0〜1 で、0 なら元の色のまま
function brighten([red, green, blue]: Rgb, glow: number): Rgb {
  const lift = (channel: number) => Math.round(channel + (255 - channel) * glow * glow);
  return [lift(red), lift(green), lift(blue)];
}

/**
 * ロゴに左上から右下へのグラデーションを掛け、キャッチコピーは薄く表示する。
 * frame を渡すと、アニメーションの途中の 1 コマを描く。省くと、描き終えた状態になる。
 */
export function colorizeLogo(
  lines: string[],
  colorMode: ColorMode,
  { sweepFront = Infinity, taglineLength = Infinity }: Frame = {},
): string[] {
  if (colorMode === 'none') return lines;
  const width = Math.max(...lines.map((line) => line.length));
  return lines.map((line, row) => {
    const taglineStart = line.indexOf(TAGLINE);
    const art = taglineStart === -1 ? line : line.slice(0, taglineStart);
    // 光の帯は斜めに走る。下の行ほど遅れて届く
    const rowFront = sweepFront - row * SWEEP_SLANT;
    let colored = '';
    let currentColor = '';
    for (let column = 0; column < art.length; column++) {
      const char = art.charAt(column);
      if (char === ' ' || column > rowFront) {
        colored += ' ';
        continue;
      }
      const position =
        HORIZONTAL_WEIGHT * (column / Math.max(1, width - 1)) +
        (1 - HORIZONTAL_WEIGHT) * (row / Math.max(1, lines.length - 1));
      // 光の帯の中(先頭から GLOW_WIDTH 桁以内)だけ明るくする
      const glow = Math.max(0, 1 - (rowFront - column) / GLOW_WIDTH);
      const color = foregroundColor(brighten(gradientColorAt(position), glow), colorMode);
      // 同じ色が続くときは、エスケープシーケンスを繰り返さない
      if (color !== currentColor) colored += color;
      currentColor = color;
      colored += char;
    }
    if (taglineStart !== -1) {
      colored += `${ANSI_RESET}${ANSI_DIM}${line.slice(taglineStart, taglineStart + taglineLength)}`;
    }
    return `${colored}${ANSI_RESET}`;
  });
}

/**
 * アニメーションの全コマ。光の帯が左から右へ走ってロゴを描き、続けてキャッチコピーを打ち出す。
 * 最後のコマは、アニメーションしないときの表示と同じになる。
 */
export function animationFrames(logo: Logo, colorMode: ColorMode): string[][] {
  // 光の帯の先頭が、最も遅れて届く最下行の右端に達すると、ロゴを描き切る
  const drawDistance = logo.width + (logo.lines.length - 1) * SWEEP_SLANT;
  const taglineFullLength = Math.max(
    0,
    ...logo.lines.map((line) => (line.includes(TAGLINE) ? line.length - line.indexOf(TAGLINE) : 0)),
  );
  const frames: string[][] = [];
  const addFrame = (frame: Frame) => frames.push(colorizeLogo(logo.lines, colorMode, frame));
  // 各段階のコマを、その段階の進み具合(0 より大きく 1 以下)ごとに作る
  const eachProgress = (durationMs: number, callback: (progress: number) => void) => {
    const frameCount = Math.max(1, Math.round(durationMs / FRAME_INTERVAL_MS));
    for (let frame = 1; frame <= frameCount; frame++) callback(frame / frameCount);
  };

  // 1. ロゴを描く。待たせないよう速く走り出し、最後はゆっくり止まる
  eachProgress(DRAW_DURATION_MS, (progress) => {
    const eased = 1 - (1 - progress) ** 2;
    addFrame({ sweepFront: eased * drawDistance, taglineLength: 0 });
  });
  // 2. 光の帯を、帯の幅だけ先へ進めてロゴから抜けさせる
  eachProgress(SETTLE_DURATION_MS, (progress) => {
    addFrame({ sweepFront: drawDistance + GLOW_WIDTH * progress, taglineLength: 0 });
  });
  // 3. キャッチコピーを打ち出す
  eachProgress(TAGLINE_DURATION_MS, (progress) => {
    addFrame({ taglineLength: Math.ceil(taglineFullLength * progress) });
  });
  return frames;
}

/**
 * アニメーションさせてよいか。
 * - 色を使えない端末では、光の帯を表せない
 * - CI のログや、KARURA_NO_ANIMATION を設定した利用者の端末では、動きのある表示を避ける
 * - 書き直しのためにカーソルを上へ戻すので、ロゴ全体が画面の高さに収まっている必要がある
 */
export function shouldAnimate(
  logo: Pick<Logo, 'lines'>,
  colorMode: ColorMode,
  { rows = DEFAULT_ROWS, env = process.env }: { rows?: number; env?: NodeJS.ProcessEnv } = {},
): boolean {
  if (colorMode === 'none' || env.CI || env.KARURA_NO_ANIMATION) return false;
  return logo.lines.length + 2 <= rows;
}

/** コマを順に、同じ位置へ描き直して表示する */
export async function playAnimation(frames: string[][], stream: BannerStream = process.stdout): Promise<void> {
  const height = frames[0]?.length ?? 0;
  const showCursor = () => stream.write(SHOW_CURSOR);
  // 途中で Ctrl+C を押されても、カーソルを消したままにしない
  const onInterrupt = () => {
    showCursor();
    process.exit(130);
  };
  process.once('SIGINT', onInterrupt);
  stream.write(HIDE_CURSOR);
  try {
    for (const [index, frame] of frames.entries()) {
      const moveUp = index === 0 ? '' : `\x1b[${height}A`;
      // 行頭に戻って描き、前のコマの残りを行末まで消す
      const body = frame.map((line) => `\r${line}\x1b[K\n`).join('');
      // 対応する端末では、1 コマをまとめて描かせてちらつきを防ぐ
      stream.write(`${SYNCHRONIZED_START}${moveUp}${body}${SYNCHRONIZED_END}`);
      await new Promise((resolve) => setTimeout(resolve, FRAME_INTERVAL_MS));
    }
  } finally {
    showCursor();
    process.removeListener('SIGINT', onInterrupt);
  }
}

function chooseTerminalLogo(version: string, stream: BannerStream, options: Environment): Logo | null {
  const terminal = { columns: stream.columns || DEFAULT_COLUMNS, symbols: canDrawSymbols(options) };
  return chooseLogo(readLogos(version), terminal);
}

/**
 * karura init の冒頭にロゴを表示する。アニメーションできる端末では、アニメーションさせる。
 * 出力がパイプやファイルに渡されるとき(端末でないとき)は、受け取る側の邪魔になるため表示しない。
 * @param options 端末の判定に使う環境。省くと実行中の環境を使う
 */
export async function showBanner(
  version: string,
  stream: BannerStream = process.stdout,
  options: Environment = {},
): Promise<void> {
  if (!stream.isTTY) return;
  const logo = chooseTerminalLogo(version, stream, options);
  const colorMode = detectColorMode(stream);
  // ロゴの前後に、空行を 1 行ずつ置く
  stream.write('\n');
  if (logo && shouldAnimate(logo, colorMode, { rows: stream.rows, env: options.env })) {
    await playAnimation(animationFrames(logo, colorMode), stream);
  } else {
    // どのロゴも収まらない狭い端末では、名前とキャッチコピーだけを出す
    const lines = logo ? colorizeLogo(logo.lines, colorMode) : [`  KARURA  v${version}`, `  ${TAGLINE}`];
    stream.write(lines.map((line) => `${line}\n`).join(''));
  }
  stream.write('\n');
}
