// 端末の機能(記号や色を表示できるか)を調べ、それに合わせて出力を飾る。飾りに使う配色も、ここで定める

/** 端末が使える色の数 */
export type ColorMode = 'none' | 'ansi256' | 'truecolor';
/** 赤・緑・青の値(それぞれ 0〜255) */
export type Rgb = readonly [red: number, green: number, blue: number];

/** 端末の判定に使う環境。省いた項目は、実行中の環境を使う */
export interface Environment {
  platform?: string;
  env?: NodeJS.ProcessEnv;
}

/** 出力先のうち、飾り方を決めるのに使うもの */
export interface TerminalStream {
  isTTY?: boolean;
  getColorDepth?: () => number;
}

export const ANSI_RESET = '\x1b[0m';
// 強調に使う色。ロゴのグラデーションの終わりの赤茶
const ACCENT_COLOR: Rgb = [180, 110, 85];
// ロゴに左上から右下へ掛けるグラデーションの色(左から順に)。ブランドの配色が決まったら差し替える。
// ロゴに合わせてグレーを基調にし、右端にだけ控えめな赤茶(強調に使う色)を差す。
// 白い背景でも黒い背景でも読めるよう、どの色も中間の明るさにして、両方とのコントラスト比を 3.5:1 以上にしている
export const LOGO_GRADIENT: readonly Rgb[] = [[125, 125, 128], [135, 132, 132], [150, 138, 132], ACCENT_COLOR];

/**
 * ブロック文字や絵文字などの記号を、崩さずに表示できる端末か。
 * - 日本語環境の Windows では、従来のコンソールや Git Bash で記号が 2 文字幅で表示されて崩れる。
 *   そのため Windows では、Windows Terminal と VS Code のターミナルに限る
 * - Linux のコンソール画面(TERM=linux)や機能のない端末(TERM=dumb)は、記号を表示できないことがある
 * - 文字コードが UTF-8 でない端末では、記号が文字化けする
 */
export function canDrawSymbols({ platform = process.platform, env = process.env }: Environment = {}): boolean {
  if (platform === 'win32') return Boolean(env.WT_SESSION) || env.TERM_PROGRAM === 'vscode';
  if (env.TERM === 'linux' || env.TERM === 'dumb') return false;
  const locale = env.LC_ALL || env.LC_CTYPE || env.LANG || '';
  return /utf-?8/i.test(locale);
}

/** 端末が使える色の数。Node が NO_COLOR・FORCE_COLOR・TERM などの環境変数から判定した結果に従う */
export function detectColorMode(stream: TerminalStream): ColorMode {
  const colorDepth = stream.getColorDepth?.() ?? 1;
  if (colorDepth >= 24) return 'truecolor';
  if (colorDepth >= 8) return 'ansi256';
  return 'none';
}

/** 文字色を変えるエスケープシーケンス。256 色の端末では、6 段階 × RGB の色(16〜231 番)のうち近いものに丸める */
export function foregroundColor([red, green, blue]: Rgb, colorMode: ColorMode): string {
  if (colorMode === 'truecolor') return `\x1b[38;2;${red};${green};${blue}m`;
  const toLevel = (value: number) => (value < 48 ? 0 : value < 115 ? 1 : Math.floor((value - 35) / 40));
  return `\x1b[38;5;${16 + 36 * toLevel(red) + 6 * toLevel(green) + toLevel(blue)}m`;
}

/**
 * 出力先に合わせて文字を飾る関数をまとめて返す。
 * 端末でない(パイプやファイルに渡す)ときや、記号・色を表示できない端末では、飾らずにそのまま返す。
 */
export function createDecorator(stream: TerminalStream = process.stdout, options: Environment = {}) {
  const isTerminal = Boolean(stream.isTTY);
  const canShowEmoji = isTerminal && canDrawSymbols(options);
  const colorMode = isTerminal ? detectColorMode(stream) : 'none';
  const style = (start: string, end: string) => (text: string) => (colorMode === 'none' ? text : `${start}${text}${end}`);
  return {
    // 絵文字のあとに空白を 1 つ置く。表示できない端末では何も出さない
    emoji: (emoji: string) => (canShowEmoji ? `${emoji} ` : ''),
    bold: style('\x1b[1m', '\x1b[22m'),
    accent: style(foregroundColor(ACCENT_COLOR, colorMode), '\x1b[39m'),
    // 利用者が入力するコマンドは、水色で目立たせる
    command: style('\x1b[36m', '\x1b[39m'),
  };
}

// 端末で 2 文字分の幅を取る文字(日本語の文字・全角の記号 等)か
const isWideCharacter = (codePoint: number) =>
  (codePoint >= 0x1100 && codePoint <= 0x115f) ||
  (codePoint >= 0x2e80 && codePoint <= 0xa4cf) ||
  (codePoint >= 0xac00 && codePoint <= 0xd7a3) ||
  (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
  (codePoint >= 0xfe30 && codePoint <= 0xfe4f) ||
  (codePoint >= 0xff00 && codePoint <= 0xff60) ||
  (codePoint >= 0xffe0 && codePoint <= 0xffe6);

/** 端末での表示の幅(半角の文字数)。日本語の文字は 2 文字分として数える */
export const displayWidth = (text: string) => [...text].reduce((width, character) => width + (isWideCharacter(character.codePointAt(0)!) ? 2 : 1), 0);

/** 表示の幅が width になるまで、末尾に空白を足す。padEnd と違い、日本語の文字を 2 文字分として数える */
export const padEndToWidth = (text: string, width: number) => text + ' '.repeat(Math.max(0, width - displayWidth(text)));
