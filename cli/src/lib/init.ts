import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

// このファイル(cli/src/lib/init.ts。ビルド後は cli/dist/lib/init.js)の 3 つ上がパッケージ直下
export const PACKAGE_ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const PACKAGE_JSON: { version: string; files: string[] } = JSON.parse(
  fs.readFileSync(path.join(PACKAGE_ROOT, 'package.json'), 'utf8'),
);
export const VERSION = PACKAGE_JSON.version;

// package.json の "files" のうち、CLI 自身(cli/)以外を導入先にコピーする。ディレクトリは配下をすべて含める。
// "files" にはパスをそのまま書く前提で、ワイルドカードは解釈しない。
const PATHS_TO_COPY = PACKAGE_JSON.files.filter((entry) => !entry.startsWith('cli/'));

// 既存があれば上書きせず、足りない設定だけを足す
const SETTINGS_FILE = '.claude/settings.json';
// KARURA が管理するファイルなので、既存と内容が違っても衝突にせず書き直す
export const MANIFEST_FILE = '.karura/manifest.json';

/** 導入先の 1 ファイルに対する操作 */
export type Action = 'create' | 'overwrite' | 'merge' | 'skip' | 'conflict';
type WriteAction = 'create' | 'overwrite' | 'merge';
const WRITE_ACTIONS: ReadonlySet<Action> = new Set<WriteAction>(['create', 'overwrite', 'merge']);

/** 操作の対象のファイル */
interface StepTarget {
  /** 導入先から見た相対パス(区切りは /) */
  relativePath: string;
  /** 書き込み先の絶対パス */
  destPath: string;
  /** 書き込んだあとに実行権限を付けるか */
  executable: boolean;
  /** 利用者のファイルを残し、KARURA の版を別名で置くときの、残したファイルの相対パス */
  keptPath?: string;
}

/** 書き込める操作。skip(同じ内容なので書き込まない)も、導入記録に載せるため内容を持つ */
export interface WritableStep extends StepTarget {
  action: WriteAction | 'skip';
  content: Buffer;
}

/** 書き込めない操作 */
export interface ConflictStep extends StepTarget {
  action: 'conflict';
  reason: string;
  /** --force で解消できるか */
  forceable: boolean;
}

/** 導入先の 1 ファイルに対する操作。planInit が作り、applyPlan が実行する */
export type Step = WritableStep | ConflictStep;

export interface PlanOptions {
  /** 既存のファイルと内容が違うとき、上書きする */
  force?: boolean;
  /** 既存のファイルと内容が違うとき、既存を残して KARURA の版を別名で置く */
  keepExisting?: boolean;
}

const toPosixPath = (nativePath: string) => nativePath.split(path.sep).join('/');
const sha256 = (content: Buffer) => createHash('sha256').update(content).digest('hex');
const toJsonBuffer = (value: unknown) => Buffer.from(`${JSON.stringify(value, null, 2)}\n`);
const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
// 実際に書き込む操作か
const writesFile = (step: Step): step is WritableStep & { action: WriteAction } => WRITE_ACTIONS.has(step.action);
// --force を付けても解消できない衝突にする
const cannotWrite = (target: StepTarget, reason: string): ConflictStep => ({
  ...target,
  action: 'conflict',
  reason,
  forceable: false,
});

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

// 導入先の中のパスは導入先からの相対パスで示す。導入先そのものと導入先の外は絶対パスで示す
function toDisplayPath(targetDir: string, absolutePath: string): string {
  const relativePath = relativePathInside(targetDir, absolutePath);
  return relativePath ? toPosixPath(relativePath) : absolutePath;
}

/** 導入先に、karura init で一度でも導入したことがあるか。導入すると、必ず導入記録を書く */
export function isInstalled(targetDir: string): boolean {
  return fs.existsSync(path.join(targetDir, MANIFEST_FILE));
}

// ホームフォルダに導入すると、~/.claude/ と ~/CLAUDE.md がすべてのプロジェクトに効いてしまう
export function isHomeDirectory(dir: string): boolean {
  const homeDir = os.homedir();
  if (path.resolve(dir) === path.resolve(homeDir)) return true;
  try {
    return fs.realpathSync.native(dir) === fs.realpathSync.native(homeDir);
  } catch {
    // dir がまだ無いなら、ホームフォルダではない
    return false;
  }
}

export function listFilesToCopy(): string[] {
  const files: string[] = [];
  for (const copyPath of PATHS_TO_COPY) {
    const absolutePath = path.join(PACKAGE_ROOT, copyPath);
    if (!fs.statSync(absolutePath).isDirectory()) {
      files.push(copyPath);
      continue;
    }
    // シンボリックリンクは isFile() が false になるため、コピー対象から外れる
    for (const entry of fs.readdirSync(absolutePath, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const entryPath = path.join(entry.parentPath, entry.name);
      files.push(toPosixPath(path.relative(PACKAGE_ROOT, entryPath)));
    }
  }
  return files.sort();
}

/**
 * 既存のファイルと内容が違うときに、KARURA の版を置くパス。拡張子の前に .karura を入れ、
 * KARURA から持ってきたものだと名前で分かるようにする(例: CLAUDE.md → CLAUDE.karura.md)。
 * @param relativePath 区切りが / の相対パス
 */
export function toKaruraCopyPath(relativePath: string): string {
  const { dir, name, ext } = path.posix.parse(relativePath);
  return path.posix.join(dir, `${name}.karura${ext}`);
}

// existing の値を残したまま、additions にしかないキーと配列の要素だけを足す
export function addMissing(existing: unknown, additions: unknown): unknown {
  if (Array.isArray(existing) && Array.isArray(additions)) {
    const merged: unknown[] = [...existing];
    for (const item of additions) {
      const alreadyIncluded = merged.some((current) => isDeepStrictEqual(current, item));
      if (!alreadyIncluded) merged.push(item);
    }
    return merged;
  }
  if (isPlainObject(existing) && isPlainObject(additions)) {
    const merged = { ...existing };
    for (const [key, value] of Object.entries(additions)) {
      merged[key] = Object.hasOwn(existing, key) ? addMissing(existing[key], value) : value;
    }
    return merged;
  }
  // 値どうし、または型が食い違う場合は、既存の値を優先する
  return existing;
}

// 導入先のパスを根元から 1 つずつたどり、書き込めない理由があれば返す。なければ null を返す。
// - シンボリックリンク・ハードリンク: たどると導入先の外のファイルを書き換えるおそれがある
// - 途中のパスにあるファイル: フォルダを作れず、書き込みが途中で失敗する
function findUnwritableReason(targetDir: string, relativePath: string): string | null {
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

// 書き込む操作について、書き込む権限がなければ理由を返す。権限があれば null を返す。
// 書き込みの途中で権限エラーになり、一部だけ書いた状態を残さないため。
function findPermissionDeniedReason(step: Step, targetDir: string): string | null {
  if (!writesFile(step)) return null;
  // まだ無いファイルは、すでにある一番近いフォルダに書き込めるかで判断する
  const checkedPath = step.action === 'create' ? findNearestExistingDirectory(step.destPath) : step.destPath;
  try {
    fs.accessSync(checkedPath, fs.constants.W_OK);
    return null;
  } catch {
    return `no write permission for ${toDisplayPath(targetDir, checkedPath)}`;
  }
}

type SettingsMerge = Pick<WritableStep, 'action' | 'content'> | Pick<ConflictStep, 'action' | 'reason' | 'forceable'>;

function planSettingsMerge(karuraContent: Buffer, destPath: string): SettingsMerge {
  const existingContent = fs.readFileSync(destPath);
  let existingSettings: unknown;
  try {
    // Windows のエディタが先頭に付けることがある BOM は、JSON.parse では読めないため取り除く
    existingSettings = JSON.parse(existingContent.toString('utf8').replace(/^﻿/, ''));
  } catch {
    // 利用者の deny 設定などを失わないよう、--force を付けても上書きしない
    return { action: 'conflict', reason: 'not valid JSON', forceable: false };
  }
  const karuraSettings: unknown = JSON.parse(karuraContent.toString('utf8'));
  const mergedSettings = addMissing(existingSettings, karuraSettings);
  if (isDeepStrictEqual(mergedSettings, existingSettings)) {
    return { action: 'skip', content: existingContent };
  }
  return { action: 'merge', content: toJsonBuffer(mergedSettings) };
}

// 書き込み先がまだ無ければ作り、同じ内容なら何もせず、違えば書き直す
function planWrite(step: StepTarget, content: Buffer): WritableStep {
  if (!fs.existsSync(step.destPath)) return { ...step, action: 'create', content };
  if (content.equals(fs.readFileSync(step.destPath))) return { ...step, action: 'skip', content };
  return { ...step, action: 'overwrite', content };
}

// 利用者のファイルは残し、KARURA の版を別名で置く。
// 別名のファイルは KARURA の版を置く場所なので、前回置いたものが古ければ新しい版に置き換える
function planKaruraCopy({ relativePath, executable }: StepTarget, content: Buffer, targetDir: string): Step {
  const copyPath = toKaruraCopyPath(relativePath);
  const step = { relativePath: copyPath, destPath: path.join(targetDir, copyPath), executable, keptPath: relativePath };
  const unwritableReason = findUnwritableReason(targetDir, copyPath);
  if (unwritableReason) return cannotWrite(step, unwritableReason);
  return planWrite(step, content);
}

function planFile(relativePath: string, targetDir: string, { force, keepExisting }: Required<PlanOptions>): Step {
  const sourcePath = path.join(PACKAGE_ROOT, relativePath);
  const destPath = path.join(targetDir, relativePath);
  const content = fs.readFileSync(sourcePath);
  const executable = (fs.statSync(sourcePath).mode & 0o111) !== 0;
  const step = { relativePath, destPath, executable };

  const unwritableReason = findUnwritableReason(targetDir, relativePath);
  if (unwritableReason) return cannotWrite(step, unwritableReason);
  if (relativePath === SETTINGS_FILE && fs.existsSync(destPath)) {
    return { ...step, ...planSettingsMerge(content, destPath) };
  }
  const write = planWrite(step, content);
  // 上書きになるのは、既存のファイルと内容が違うとき。force でなければ、利用者のファイルを書き換えない
  if (write.action !== 'overwrite' || force) return write;
  if (keepExisting) return planKaruraCopy(step, content, targetDir);
  return { ...step, action: 'conflict', reason: 'differs from the existing file', forceable: true };
}

function planManifest(targetDir: string, fileSteps: Step[]): Step {
  const destPath = path.join(targetDir, MANIFEST_FILE);
  const step = { relativePath: MANIFEST_FILE, destPath, executable: false };
  const unwritableReason = findUnwritableReason(targetDir, MANIFEST_FILE);
  if (unwritableReason) return cannotWrite(step, unwritableReason);

  // 衝突したファイルは内容を持たない。衝突があれば何も書き込まないので、除いて記録してかまわない
  const writableSteps = fileSteps.filter((fileStep) => fileStep.action !== 'conflict');
  const hashes = Object.fromEntries(writableSteps.map((fileStep) => [fileStep.relativePath, sha256(fileStep.content)]));
  return planWrite(step, toJsonBuffer({ karuraVersion: VERSION, files: hashes }));
}

/**
 * 何も書き込まずに、導入記録を含むファイルごとの操作を決める。
 * 既存のファイルと内容が違うとき、force なら上書きし、keepExisting なら既存を残して KARURA の版を別名で置く。
 * どちらでもなければ衝突にする。
 */
export function planInit(targetDir: string, { force = false, keepExisting = false }: PlanOptions = {}): Step[] {
  const fileSteps = listFilesToCopy().map((relativePath) => planFile(relativePath, targetDir, { force, keepExisting }));
  const steps = [...fileSteps, planManifest(targetDir, fileSteps)];
  return steps.map((step) => {
    const permissionDeniedReason = findPermissionDeniedReason(step, targetDir);
    return permissionDeniedReason ? cannotWrite(step, permissionDeniedReason) : step;
  });
}

// 読める人にだけ実行権限を足す。0755 に固定すると、利用者が狭めていた既存のファイルの権限を広げてしまうため
function addExecutePermission(filePath: string): void {
  const permissions = fs.statSync(filePath).mode & 0o777;
  fs.chmodSync(filePath, permissions | ((permissions & 0o444) >> 2));
}

export function applyPlan(steps: Step[]): void {
  if (steps.some((step) => step.action === 'conflict')) {
    throw new Error('Cannot write files while there are conflicts.');
  }
  for (const step of steps) {
    if (!writesFile(step)) continue;
    fs.mkdirSync(path.dirname(step.destPath), { recursive: true });
    fs.writeFileSync(step.destPath, step.content);
    if (step.executable) addExecutePermission(step.destPath);
  }
}
