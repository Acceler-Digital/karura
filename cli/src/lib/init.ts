import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { composeFiles, loadModes, toPosixPath, type ComposedFile } from './compose.ts';
import { isPlainObject, parseJsonText } from './json-text.ts';
import { MANIFEST_FILE, manifestContent, toJsonBuffer } from './project-state.ts';

export { PACKAGE_ROOT, VERSION } from './compose.ts';
export { MANIFEST_FILE, isInstalled } from './project-state.ts';

// 既存があれば上書きせず、足りない設定だけを足す
export const SETTINGS_FILE = '.claude/settings.json';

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

export const sha256 = (content: Buffer) => createHash('sha256').update(content).digest('hex');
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

/** mode(省略時は既定のモード)で導入先に書くファイルのパス */
export function listFilesToCopy(mode = loadModes().default): string[] {
  return composeFiles(mode).map((file) => file.path);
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
    if (stat.isSymbolicLink()) return `${displayPath}は、シンボリックリンクです`;
    if (!isLastSegment && !stat.isDirectory()) return `${displayPath}は、フォルダではありません`;
    if (isLastSegment && !stat.isFile()) return '通常のファイルではありません';
    if (isLastSegment && stat.nlink > 1) return 'ほかのファイルとハードリンクしています';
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
    return `${toDisplayPath(targetDir, checkedPath)}に書き込む権限がありません`;
  }
}

// 書き込む操作について、書き込む権限がなければ理由を返す。権限があれば null を返す。
// 書き込みの途中で権限エラーになり、一部だけ書いた状態を残さないため。
function findPermissionDeniedReason(step: Step, targetDir: string): string | null {
  return writesFile(step) ? findWritePermissionReason(targetDir, step.destPath) : null;
}

/**
 * KARURA の settings.json を、既存の settings.json に足す。足すものがなければ skip を返す。
 * 既存が JSON として読めなければ null を返す
 */
export function mergeSettings(karuraContent: Buffer, existingContent: Buffer): { action: 'merge' | 'skip'; content: Buffer } | null {
  let existingSettings: unknown;
  try {
    existingSettings = parseJsonText(existingContent.toString('utf8'));
  } catch {
    return null;
  }
  const karuraSettings: unknown = JSON.parse(karuraContent.toString('utf8'));
  const mergedSettings = addMissing(existingSettings, karuraSettings);
  if (isDeepStrictEqual(mergedSettings, existingSettings)) return { action: 'skip', content: existingContent };
  return { action: 'merge', content: toJsonBuffer(mergedSettings) };
}

type SettingsMerge = Pick<WritableStep, 'action' | 'content'> | Pick<ConflictStep, 'action' | 'reason' | 'forceable'>;

function planSettingsMerge(karuraContent: Buffer, destPath: string): SettingsMerge {
  // 利用者の deny 設定などを失わないよう、JSON として読めなければ --force を付けても上書きしない
  return mergeSettings(karuraContent, fs.readFileSync(destPath)) ?? { action: 'conflict', reason: 'JSONとして読めません', forceable: false };
}

// 書き込み先がまだ無ければ作り、同じ内容なら何もせず、違えば書き直す
function planWrite(step: StepTarget, content: Buffer): WritableStep {
  if (!fs.existsSync(step.destPath)) return { ...step, action: 'create', content };
  if (content.equals(fs.readFileSync(step.destPath))) return { ...step, action: 'skip', content };
  return { ...step, action: 'overwrite', content };
}

// 導入先の target に書く操作を、plan で決める。書き込めない理由があれば、中身を読む前に衝突にする。
// シンボリックリンクをたどって導入先の外を読んだり、フォルダを読もうとして失敗したりしないため
function planTarget(targetDir: string, target: Omit<StepTarget, 'destPath'>, plan: (step: StepTarget) => Step): Step {
  const step = { ...target, destPath: path.join(targetDir, target.relativePath) };
  const unwritableReason = findUnwritableReason(targetDir, target.relativePath);
  return unwritableReason ? cannotWrite(step, unwritableReason) : plan(step);
}

// 利用者のファイルは残し、KARURA の版を別名で置く。
// 別名のファイルは KARURA の版を置く場所なので、前回置いたものが古ければ新しい版に置き換える
function planKaruraCopy({ relativePath, executable }: StepTarget, content: Buffer, targetDir: string): Step {
  const copy = { relativePath: toKaruraCopyPath(relativePath), executable, keptPath: relativePath };
  return planTarget(targetDir, copy, (step) => planWrite(step, content));
}

function planFile(file: ComposedFile, targetDir: string, { force, keepExisting }: Required<PlanOptions>): Step {
  return planTarget(targetDir, { relativePath: file.path, executable: file.executable }, (step) => {
    if (step.relativePath === SETTINGS_FILE && fs.existsSync(step.destPath)) {
      return { ...step, ...planSettingsMerge(file.content, step.destPath) };
    }
    const write = planWrite(step, file.content);
    // 上書きになるのは、既存のファイルと内容が違うとき。force でなければ、利用者のファイルを書き換えない
    if (write.action !== 'overwrite' || force) return write;
    if (keepExisting) return planKaruraCopy(step, file.content, targetDir);
    return { ...step, action: 'conflict', reason: '既存のファイルと内容が違います', forceable: true };
  });
}

// .karura/ 配下の、KARURA が管理するファイルを書く操作
function planStateFile(targetDir: string, relativePath: string, content: Buffer): Step {
  return planTarget(targetDir, { relativePath, executable: false }, (step) => planWrite(step, content));
}

function planManifest(targetDir: string, fileSteps: Step[], mode: string): Step {
  // 衝突したファイルは内容を持たない。衝突があれば何も書き込まないので、除いて記録してかまわない
  const writableSteps = fileSteps.filter((fileStep) => fileStep.action !== 'conflict');
  const hashes = Object.fromEntries(writableSteps.map((fileStep) => [fileStep.relativePath, sha256(fileStep.content)]));
  return planStateFile(targetDir, MANIFEST_FILE, manifestContent(mode, hashes));
}

/**
 * 何も書き込まずに、mode を合成した files を導入するための、ファイルごとの操作を決める。
 * 導入記録(今のモードを含む)を書く操作も含む。
 * 導入済みかどうかは導入記録で決まるため、導入記録を最後に書く。途中で止まっても未導入のままになり、同じコマンドで入れ直せる(仕様書 §6.4)。
 * 既存のファイルと内容が違うとき、force なら上書きし、keepExisting なら既存を残して KARURA の版を別名で置く。
 * どちらでもなければ衝突にする。
 */
export function planInit(
  targetDir: string,
  files: readonly ComposedFile[],
  mode: string,
  { force = false, keepExisting = false }: PlanOptions = {},
): Step[] {
  const fileSteps = files.map((file) => planFile(file, targetDir, { force, keepExisting }));
  const steps = [
    ...fileSteps,
    planManifest(targetDir, fileSteps, mode),
  ];
  return steps.map((step) => {
    const permissionDeniedReason = findPermissionDeniedReason(step, targetDir);
    return permissionDeniedReason ? cannotWrite(step, permissionDeniedReason) : step;
  });
}

// 読める人にだけ実行権限を足す。0755 に固定すると、利用者が狭めていた既存のファイルの権限を広げてしまうため
export function addExecutePermission(filePath: string): void {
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
