// 文字列を扱う小さな関数。Markdown(パッチ・frontmatter・SKILL.md)を読むときに使う
import { stripBom } from './json-text.ts';

/** 正規表現の中で、文字どおりに当てはまるようにする */
export const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** BOM を取り除き、改行を LF にそろえる */
export const toLfText = (content: Buffer | string) => stripBom(content.toString()).replace(/\r\n/g, '\n');
