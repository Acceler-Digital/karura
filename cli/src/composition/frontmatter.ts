// Markdown の先頭の frontmatter(--- で囲まれた部分)を読む
import { escapeRegExp, toLfText } from '../text.ts';

/** 先頭の --- で囲まれた frontmatter の、閉じる --- の行番号。frontmatter がなければ null */
export function findFrontmatterEnd(lines: readonly string[]): number | null {
  if (lines[0]?.trimEnd() !== '---') return null;
  const end = lines.findIndex((line, index) => index > 0 && line.trimEnd() === '---');
  return end > 0 ? end : null;
}

const unquote = (value: string) => value.trim().replace(/^(['"])(.*)\1$/, '$2');

/**
 * frontmatter から、key のリストを読む。ブロック形式(「  - 値」の行が続く)・[a, b] の形・1 つの値のいずれも読む。
 * 依存パッケージを足さないため、YAML の一部だけを扱う
 */
export function readFrontmatterList(content: Buffer | string, key: string): string[] {
  const lines = toLfText(content).split('\n');
  const end = findFrontmatterEnd(lines);
  if (end === null) return [];
  const keyLine = new RegExp(`^${escapeRegExp(key)}:\\s*(.*)$`);
  for (let index = 1; index < end; index++) {
    const value = keyLine.exec(lines[index]!)?.[1]?.trim();
    if (value === undefined) continue;
    if (value.startsWith('[') && value.endsWith(']')) return value.slice(1, -1).split(',').map(unquote).filter(Boolean);
    if (value !== '') return [unquote(value)];
    const items: string[] = [];
    for (let itemIndex = index + 1; itemIndex < end; itemIndex++) {
      const item = /^\s*-\s+(.+?)\s*$/.exec(lines[itemIndex]!);
      if (!item) break;
      items.push(unquote(item[1]!));
    }
    return items;
  }
  return [];
}
