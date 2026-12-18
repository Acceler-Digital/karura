// 導入(仕様書 §6)の計画。何も書き込まずに、導入先のファイルごとの操作を決める。計画の適用は apply.ts が行う
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ComposedFile } from '../composition/compose.ts';
import { findUnwritableReason, findWritePermissionReason } from '../target-project/file-writing.ts';
import { toKaruraCopyPath } from '../target-project/karura-copy.ts';
import { MANIFEST_FILE, manifestContent, sha256 } from '../target-project/manifest.ts';
import { SETTINGS_FILE, mergeSettings } from '../target-project/settings-merge.ts';

/** 導入先の 1 ファイルに対する操作 */
export type InitAction = 'create' | 'overwrite' | 'merge' | 'skip' | 'conflict';
type WriteAction = 'create' | 'overwrite' | 'merge';
const WRITE_ACTIONS: ReadonlySet<InitAction> = new Set<WriteAction>(['create', 'overwrite', 'merge']);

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

/** 導入先の 1 ファイルに対する操作。planInit が作り、applyInitPlan が実行する */
export type Step = WritableStep | ConflictStep;

export interface PlanOptions {
  /** 既存のファイルと内容が違うとき、上書きする */
  force?: boolean;
  /** 既存のファイルと内容が違うとき、既存を残して KARURA の版を別名で置く */
  keepExisting?: boolean;
}

/** 実際に書き込む操作(create・overwrite・merge)か。skip と conflict は書き込まない */
export const writesFile = (step: Step): step is WritableStep & { action: WriteAction } => WRITE_ACTIONS.has(step.action);
// --force を付けても解消できない衝突にする
const cannotWrite = (target: StepTarget, reason: string): ConflictStep => ({
  ...target,
  action: 'conflict',
  reason,
  forceable: false,
});

/**
 * dir がホームフォルダか。シンボリックリンクをたどった先も比べる。
 * ホームフォルダに導入すると、~/.claude/ と ~/CLAUDE.md がすべてのプロジェクトに効いてしまうため、導入先にさせない
 */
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

// 書き込む操作について、書き込む権限がなければ理由を返す。権限があれば null を返す。
// 書き込みの途中で権限エラーになり、一部だけ書いた状態を残さないため。
function findPermissionDeniedReason(step: Step, targetDir: string): string | null {
  return writesFile(step) ? findWritePermissionReason(targetDir, step.destPath) : null;
}

type SettingsMerge = Pick<WritableStep, 'action' | 'content'> | Pick<ConflictStep, 'action' | 'reason' | 'forceable'>;

function planSettingsMerge(karuraContent: Buffer, destPath: string): SettingsMerge {
  // 利用者の deny 設定などを失わないよう、JSON として読めなければ --force を付けても上書きしない
  return mergeSettings(karuraContent, fs.readFileSync(destPath)) ?? { action: 'conflict', reason: 'not valid JSON', forceable: false };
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
    return { ...step, action: 'conflict', reason: 'differs from the existing file', forceable: true };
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
