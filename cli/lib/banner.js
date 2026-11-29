import fs from 'node:fs';

// ロゴは cli/assets/ の logo*.txt に置く。端末で表示できるもののうち、幅に収まる最大のものを選ぶ。
// - サイズ違いを足すときは、ファイルを置くだけでよい(例: 広い端末向けの logo-wide.txt)
// - ファイル中の {version} は、表示するときに KARURA のバージョンに置き換える
//
// ロゴは、ブロック文字(█ ▀ ▄)などの記号で描いた版と、ASCII だけで描いた版(logo*-ascii.txt)を、サイズごとに対で置く。
// 記号は、端末によっては崩れたり表示できなかったりする(どの端末かは canDrawSymbols を参照)。
// KARURA は企業の Windows 端末での利用も想定しており、そこでは記号が崩れる従来のコンソールがまだ多く使われている。
// そうした端末でもロゴを崩さず出せるよう、どの端末でも表示できる ASCII だけの版を用意している。
const ASSETS_DIR = new URL('../assets/', import.meta.url);
const LOGO_FILE_PATTERN = /^logo.*\.txt$/;
// 端末の幅が分からないときは、昔からの標準の 80 桁とみなす
const DEFAULT_COLUMNS = 80;

// ロゴの各ファイルに書いているキャッチコピー。ロゴの中から見つけて、グラデーションを掛けずに薄く表示する
const TAGLINE = 'Enterprise AI-Driven Development Framework';
// ロゴに左上から右下へ掛けるグラデーションの色(RGB、左から順に)。ブランドの配色が決まったら差し替える。
// 白い背景の端末でも読めるよう、どの色も白との明るさの差(コントラスト比)を 3:1 前後以上にしている
const GRADIENT_STOPS = [
  [230, 120, 20],
  [235, 90, 30],
  [226, 61, 40],
];
// グラデーションの進み具合のうち、横方向が占める割合(残りは縦方向)
const HORIZONTAL_WEIGHT = 0.8;
const ANSI_RESET = '\x1b[0m';
const ANSI_DIM = '\x1b[2m';

/**
 * @typedef {object} Logo
 * @property {string} fileName
 * @property {string[]} lines
 * @property {number} width 最も長い行の文字数
 * @property {boolean} asciiOnly ASCII だけで描いているか
 */

function trimBlankLines(lines) {
  const isBlank = (line) => line.trim() === '';
  const start = lines.findIndex((line) => !isBlank(line));
  const end = lines.findLastIndex((line) => !isBlank(line));
  return start === -1 ? [] : lines.slice(start, end + 1);
}

/** @returns {Logo[]} */
export function readLogos(version) {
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

/**
 * ブロック文字などの記号を、崩さずに表示できる端末か。
 * - 日本語環境の Windows では、従来のコンソールや Git Bash で記号が 2 文字幅で表示されて崩れる。
 *   そのため Windows では、Windows Terminal と VS Code のターミナルに限る
 * - Linux のコンソール画面(TERM=linux)や機能のない端末(TERM=dumb)は、記号を表示できないことがある
 * - 文字コードが UTF-8 でない端末では、記号が文字化けする
 */
export function canDrawSymbols({ platform = process.platform, env = process.env } = {}) {
  if (platform === 'win32') return Boolean(env.WT_SESSION) || env.TERM_PROGRAM === 'vscode';
  if (env.TERM === 'linux' || env.TERM === 'dumb') return false;
  const locale = env.LC_ALL || env.LC_CTYPE || env.LANG || '';
  return /utf-?8/i.test(locale);
}

/**
 * 表示できるロゴのうち、幅に収まる最大のものを返す。収まるものがなければ null を返す。
 * @param {Logo[]} logos
 * @param {{ columns: number, symbols: boolean }} terminal
 */
export function chooseLogo(logos, { columns, symbols }) {
  const candidates = logos.filter((logo) => (symbols || logo.asciiOnly) && logo.width <= columns);
  // 幅が同じなら、記号を使った方を選ぶ
  candidates.sort((a, b) => b.width - a.width || Number(a.asciiOnly) - Number(b.asciiOnly));
  return candidates[0] ?? null;
}

/**
 * 端末が使える色の数。Node が NO_COLOR・FORCE_COLOR・TERM などの環境変数から判定した結果に従う。
 * @returns {'none' | 'ansi256' | 'truecolor'}
 */
export function detectColorMode(stream) {
  const colorDepth = stream.getColorDepth?.() ?? 1;
  if (colorDepth >= 24) return 'truecolor';
  if (colorDepth >= 8) return 'ansi256';
  return 'none';
}

// グラデーション上の位置 position(0〜1)の色を、RGB で返す
function gradientColorAt(position) {
  const scaled = Math.min(1, Math.max(0, position)) * (GRADIENT_STOPS.length - 1);
  const index = Math.min(Math.floor(scaled), GRADIENT_STOPS.length - 2);
  const from = GRADIENT_STOPS[index];
  const to = GRADIENT_STOPS[index + 1];
  return from.map((channel, i) => Math.round(channel + (to[i] - channel) * (scaled - index)));
}

// 文字色を変えるエスケープシーケンス。256 色の端末では、6 段階 × RGB の色(16〜231 番)のうち近いものに丸める
function foregroundColor([red, green, blue], colorMode) {
  if (colorMode === 'truecolor') return `\x1b[38;2;${red};${green};${blue}m`;
  const toLevel = (value) => (value < 48 ? 0 : value < 115 ? 1 : Math.floor((value - 35) / 40));
  return `\x1b[38;5;${16 + 36 * toLevel(red) + 6 * toLevel(green) + toLevel(blue)}m`;
}

/** ロゴに左上から右下へのグラデーションを掛け、キャッチコピーは薄く表示する */
export function colorizeLogo(lines, colorMode) {
  if (colorMode === 'none') return lines;
  const width = Math.max(...lines.map((line) => line.length));
  return lines.map((line, row) => {
    const taglineStart = line.indexOf(TAGLINE);
    const art = taglineStart === -1 ? line : line.slice(0, taglineStart);
    let colored = '';
    let currentColor = '';
    for (let column = 0; column < art.length; column++) {
      if (art[column] !== ' ') {
        const position =
          HORIZONTAL_WEIGHT * (column / Math.max(1, width - 1)) +
          (1 - HORIZONTAL_WEIGHT) * (row / Math.max(1, lines.length - 1));
        const color = foregroundColor(gradientColorAt(position), colorMode);
        // 同じ色が続くときは、エスケープシーケンスを繰り返さない
        if (color !== currentColor) colored += color;
        currentColor = color;
      }
      colored += art[column];
    }
    if (taglineStart !== -1) colored += `${ANSI_RESET}${ANSI_DIM}${line.slice(taglineStart)}`;
    return `${colored}${ANSI_RESET}`;
  });
}

/**
 * karura init の冒頭に表示するロゴ。表示しないときは null を返す。
 * 出力がパイプやファイルに渡されるとき(端末でないとき)は、受け取る側の邪魔になるため表示しない。
 */
export function renderBanner(version, stream = process.stdout, options = {}) {
  if (!stream.isTTY) return null;
  const terminal = { columns: stream.columns || DEFAULT_COLUMNS, symbols: canDrawSymbols(options) };
  const logo = chooseLogo(readLogos(version), terminal);
  // どのロゴも収まらない狭い端末では、名前とキャッチコピーだけを出す
  const lines = logo ? colorizeLogo(logo.lines, detectColorMode(stream)) : [`  KARURA  v${version}`, `  ${TAGLINE}`];
  return ['', ...lines, ''].join('\n');
}
