import fs from 'node:fs';

// ロゴは cli/assets/ のテキストファイルに置き、コードを触らずにデザインを差し替えられるようにしている。
// ファイル中の {version} は、表示するときに KARURA のバージョンに置き換える。
// ブロック文字などの記号を使った版
const BLOCK_LOGO_FILE = 'logo.txt';
// 記号を表示できない端末向けに、ASCII だけで描いた版
const ASCII_LOGO_FILE = 'logo-ascii.txt';

function readLogo(fileName, version) {
  const text = fs.readFileSync(new URL(`../assets/${fileName}`, import.meta.url), 'utf8');
  // 前後の空行は除き、余白はここでそろえる。Windows で改行が CRLF になっていても、同じ行に分ける
  const lines = text.replaceAll('{version}', version).trimEnd().split(/\r?\n/);
  return lines.slice(lines.findIndex((line) => line.trim() !== ''));
}

/**
 * 記号を使った版のロゴを、崩さずに表示できるか。
 * 日本語環境の Windows の従来のコンソールでは、ブロック文字や罫線が 2 文字幅で表示されて崩れるため、
 * Windows では Windows Terminal と VS Code のターミナルに限る。
 */
export function canDrawBlockLogo(stream, logoWidth, { platform = process.platform, env = process.env } = {}) {
  const isModernWindowsTerminal = Boolean(env.WT_SESSION) || env.TERM_PROGRAM === 'vscode';
  if (platform === 'win32' && !isModernWindowsTerminal) return false;
  // 端末の幅が足りないと、行が折り返されて崩れる
  return !stream.isTTY || stream.columns >= logoWidth;
}

/** karura init の冒頭に表示するロゴ */
export function renderBanner(version, stream = process.stdout, options = {}) {
  const blockLogo = readLogo(BLOCK_LOGO_FILE, version);
  const blockLogoWidth = Math.max(...blockLogo.map((line) => line.length));
  const logo = canDrawBlockLogo(stream, blockLogoWidth, options) ? blockLogo : readLogo(ASCII_LOGO_FILE, version);
  return ['', ...logo, ''].join('\n');
}
