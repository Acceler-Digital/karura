// ファイルのパスを扱う小さな関数。KARURA の決まりを知らないので、どこからでも使える
import fs from 'node:fs';
import path from 'node:path';

/** OS の区切りのパスを、区切りが / のパスにする */
export const toPosixPath = (nativePath: string) => nativePath.split(path.sep).join('/');
/** パスの辞書順の比較。UTF-8 のバイト列の順は、Unicode のコードポイントの順と同じ */
export const compareCodePoints = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b));

/**
 * baseDir から見た targetPath の相対パス。targetPath が baseDir の外にあれば null を返す。
 * targetPath が baseDir そのものなら、空文字を返す。
 */
export function relativePathInside(baseDir: string, targetPath: string): string | null {
  const relativePath = path.relative(baseDir, targetPath);
  // 別のドライブにあるときは、相対パスにできず絶対パスが返る
  const isOutside = relativePath === '..' || relativePath.startsWith(`..${path.sep}`) || path.isAbsolute(relativePath);
  return isOutside ? null : relativePath;
}

/** フォルダ配下のファイルとフォルダを、フォルダからの相対パス(区切りは /)で、パスの辞書順に並べる。シンボリックリンクは含めない */
export function listFilesUnder(dir: string): { files: string[]; dirs: string[] } {
  const files: string[] = [];
  const dirs: string[] = [];
  for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    const relativePath = toPosixPath(path.relative(dir, path.join(entry.parentPath, entry.name)));
    // 開発用の制御。Mac で npm test を動かすと、Finder が作った .DS_Store が混ざってテストが失敗するため、読み飛ばす。
    // npm のパッケージには .DS_Store が入らないので、この行が無くても利用者の結果は変わらない
    if (entry.name === '.DS_Store') continue;
    if (entry.isFile()) files.push(relativePath);
    else if (entry.isDirectory()) dirs.push(relativePath);
  }
  return { files: files.sort(compareCodePoints), dirs: dirs.sort(compareCodePoints) };
}
