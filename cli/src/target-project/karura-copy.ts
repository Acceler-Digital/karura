// 利用者のファイルを残すときに、KARURA の版を置くパス(*.karura.*)の決まり。init と mode-change の両方が使う
import path from 'node:path';

/**
 * 既存のファイルと内容が違うときに、KARURA の版を置くパス。拡張子の前に .karura を入れ、
 * KARURA から持ってきたものだと名前で分かるようにする(例: CLAUDE.md → CLAUDE.karura.md)。
 * @param relativePath 区切りが / の相対パス
 */
export function toKaruraCopyPath(relativePath: string): string {
  const { dir, name, ext } = path.posix.parse(relativePath);
  return path.posix.join(dir, `${name}.karura${ext}`);
}
