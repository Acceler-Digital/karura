// テキストを読み書きする小さな関数。Markdown(パッチ・frontmatter・SKILL.md)を読むときと、
// 導入先の設定ファイル(manifest.json・settings.json)の JSON を読み書きするときに使う。
// ほかのモジュールを読み込まないので、どこからでも使える

/** Windows のエディタが先頭に付けることがある BOM を取り除く。JSON.parse は BOM を読めないため */
const stripBom = (text: string) => text.replace(/^\uFEFF/, '');

/** BOM を取り除き、改行を LF にそろえる */
export const toLfText = (content: Buffer | string) => stripBom(content.toString()).replace(/\r\n/g, '\n');

/** 正規表現の中で、文字どおりに当てはまるようにする */
export const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** BOM を取り除いて JSON として読む。読めなければ SyntaxError を投げる */
export const parseJsonText = (text: string): unknown => JSON.parse(stripBom(text));

/** 配列でもなく null でもないオブジェクトか */
export const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** 値を、字下げした JSON のテキスト(末尾に改行)のバイト列にする。導入先に書く JSON の形をそろえるため */
export const toJsonBuffer = (value: unknown) => Buffer.from(`${JSON.stringify(value, null, 2)}\n`);
