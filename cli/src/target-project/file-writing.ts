// 導入先にファイルを書くときの決まり。書き込める場所かの確かめ方と、実行権限の付け方。init と mode-change の両方が使う
import fs from 'node:fs';
import path from 'node:path';
import { relativePathInside, toPosixPath } from '../file-paths.ts';

// 導入先の中のパスは導入先からの相対パスで示す。導入先そのものと導入先の外は絶対パスで示す
function toDisplayPath(targetDir: string, absolutePath: string): string {
  const relativePath = relativePathInside(targetDir, absolutePath);
  return relativePath ? toPosixPath(relativePath) : absolutePath;
}

/**
 * 導入先のパスを根元から 1 つずつたどり、書き込めない理由があれば返す。なければ null を返す。
 * - シンボリックリンク・ハードリンク: たどると導入先の外のファイルを書き換えるおそれがある
 * - 途中のパスにあるファイル: フォルダを作れず、書き込みが途中で失敗する
 */
export function findUnwritableReason(targetDir: string, relativePath: string): string | null {
  const segments = relativePath.split('/');
  let currentPath = targetDir;
  for (const [index, segment] of segments.entries()) {
    currentPath = path.join(currentPath, segment);
    const stat = fs.lstatSync(currentPath, { throwIfNoEntry: false });
    // ここから先はまだ無いので、新しく作れる
    if (!stat) return null;
    const displayPath = toDisplayPath(targetDir, currentPath);
    const isLastSegment = index === segments.length - 1;
    if (stat.isSymbolicLink()) return `${displayPath} is a symbolic link`;
    if (!isLastSegment && !stat.isDirectory()) return `${displayPath} is not a directory`;
    if (isLastSegment && !stat.isFile()) return 'not a regular file';
    if (isLastSegment && stat.nlink > 1) return 'hard-linked to another file';
  }
  return null;
}

function findNearestExistingDirectory(filePath: string): string {
  let dir = path.dirname(filePath);
  // ルートまでたどったら止める(存在しないドライブを指定された場合など)
  while (!fs.existsSync(dir) && path.dirname(dir) !== dir) dir = path.dirname(dir);
  return dir;
}

/**
 * absolutePath に書き込む権限がなければ理由を返す。権限があれば null を返す。
 * まだ無いファイルは、すでにある一番近いフォルダに書き込めるかで判断する
 */
export function findWritePermissionReason(targetDir: string, absolutePath: string): string | null {
  const checkedPath = fs.existsSync(absolutePath) ? absolutePath : findNearestExistingDirectory(absolutePath);
  try {
    fs.accessSync(checkedPath, fs.constants.W_OK);
    return null;
  } catch {
    return `no write permission for ${toDisplayPath(targetDir, checkedPath)}`;
  }
}

/** ファイルを読める人にだけ、実行権限を足す。0755 に固定すると、利用者が狭めていた既存のファイルの権限を広げてしまうため */
export function addExecutePermission(filePath: string): void {
  const permissions = fs.statSync(filePath).mode & 0o777;
  fs.chmodSync(filePath, permissions | ((permissions & 0o444) >> 2));
}
