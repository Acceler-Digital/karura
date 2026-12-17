// ベース以外のモードの合成結果のスナップショット(仕様書 §5.9・§10.8)。
// ベースのファイルを変えたとき、ほかのモードの合成結果がどう変わるかを、PR の差分に出すために置く。
// modules/mode-snapshots.test.ts が今の合成結果と比べる。直接動かすと(npm run update-snapshots)、今の合成結果で書き直す。
// テストのファイルではないため、npm test の対象(*.test.ts)には含めない
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { composeMode, type Composition } from '../src/composition/compose.ts';
import { loadModes } from '../src/composition/mode-list.ts';
import { PACKAGE_ROOT } from '../src/composition/package-info.ts';
import { listFilesUnder, toPosixPath } from '../src/file-paths.ts';
import { sha256 } from '../src/target-project/manifest.ts';

export const SNAPSHOTS_DIR = path.join(PACKAGE_ROOT, 'cli', 'test', 'snapshots');
export const UPDATE_COMMAND = 'npm run update-snapshots';
/** 合成結果のすべてのファイルのハッシュ。sha256sum と同じ「<ハッシュ>  <パス>」の形で、パスの辞書順に並べる */
export const HASHES_FILE = 'file-hashes.sha256';
/** ベースの合成結果と中身が違うファイル(パッチを当てた・置き換えた・足したもの)の中身 */
export const DIFFERING_FILES_DIR = 'files-differing-from-base';

/**
 * スナップショットの中でのパス。.claude は claude にし、ファイル名の末尾に .snapshot を付ける。
 * Claude Code がリポジトリの中の写しを本物のスキルや CLAUDE.md として読み込まないようにし、
 * 表記の検査(lint-text-style.py。Markdown だけが対象)の対象からも外すため
 */
export function toSnapshotPath(relativePath: string): string {
  const segments = relativePath.split('/').map((segment) => (segment === '.claude' ? 'claude' : segment));
  return `${segments.join('/')}.snapshot`;
}

/**
 * mode の合成結果のスナップショット。スナップショットのフォルダからの相対パスと中身を、パスの辞書順に返す。
 * 実行権限は、Windows では読み取れず OS によって変わるため含めない。
 * baseComposition を渡すと、ベースのモードを合成し直さずに使う
 */
export function buildModeSnapshot(
  mode: string,
  packageRoot = PACKAGE_ROOT,
  baseComposition: Composition = composeMode(loadModes(packageRoot).base, packageRoot),
): Map<string, Buffer> {
  const baseFiles = new Map(baseComposition.files.map((file) => [file.path, file.content]));
  const { files } = composeMode(mode, packageRoot, baseComposition.base);
  const snapshot = new Map<string, Buffer>([[HASHES_FILE, Buffer.from(files.map((file) => `${sha256(file.content)}  ${file.path}\n`).join(''))]]);
  for (const file of files) {
    if (!baseFiles.get(file.path)?.equals(file.content)) snapshot.set(`${DIFFERING_FILES_DIR}/${toSnapshotPath(file.path)}`, file.content);
  }
  return snapshot;
}

/** スナップショットを置くモード(ベース以外) */
export function listSnapshotModes(packageRoot = PACKAGE_ROOT): string[] {
  const { base, modes } = loadModes(packageRoot);
  return modes.map(({ id }) => id).filter((id) => id !== base);
}

/** dir の下のファイルを、dir からの相対パス(区切りは /)で、パスの辞書順に返す。dir が無ければ空 */
export function readSnapshotDir(dir: string): Map<string, Buffer> {
  if (!fs.existsSync(dir)) return new Map();
  return new Map(listFilesUnder(dir).files.map((file) => [file, fs.readFileSync(path.join(dir, file))]));
}

/** すべてのモードのスナップショットを、今の合成結果で書き直す。先にすべてを合成し、失敗すれば何も書かない */
export function writeModeSnapshots(snapshotsDir = SNAPSHOTS_DIR, packageRoot = PACKAGE_ROOT): void {
  const baseComposition = composeMode(loadModes(packageRoot).base, packageRoot);
  const snapshots = listSnapshotModes(packageRoot).map((mode) => [mode, buildModeSnapshot(mode, packageRoot, baseComposition)] as const);
  fs.rmSync(snapshotsDir, { recursive: true, force: true });
  for (const [mode, snapshot] of snapshots) {
    for (const [relativePath, content] of snapshot) {
      const filePath = path.join(snapshotsDir, mode, relativePath);
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, content);
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  writeModeSnapshots();
  console.log(`${toPosixPath(path.relative(process.cwd(), SNAPSHOTS_DIR))}/のスナップショットを書き直しました: ${listSnapshotModes().join(', ')}`);
}
