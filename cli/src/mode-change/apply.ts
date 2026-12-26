// モードの変更の計画を、確認の答えに従って適用する(仕様書 §7.9)。計画は plan.ts が作る
import fs from 'node:fs';
import path from 'node:path';
import type { ComposedFile } from '../composition/compose.ts';
import { KaruraError, describeError } from '../errors.ts';
import { compareCodePoints, relativePathInside } from '../file-paths.ts';
import { addExecutePermission, findUnwritableReason, findWritePermissionReason } from '../target-project/file-writing.ts';
import { toKaruraCopyPath } from '../target-project/karura-copy.ts';
import { BACKUP_DIR, MANIFEST_FILE, STATE_FILES, manifestContent, sha256 } from '../target-project/manifest.ts';
import { SETTINGS_FILE } from '../target-project/settings-merge.ts';
import { conflictsOf, readCurrentFile, type ModeChangePlan } from './plan.ts';

/** 確認の答え */
export interface ModeChangeAnswers {
  /** 確認の対象のファイルの扱い。keep: 残す / overwrite: 上書き */
  conflicts?: 'keep' | 'overwrite';
  /** 使わなくなる成果物を、退避用のフォルダへ移すか */
  moveUnusedArtifacts: boolean;
}

/** 適用の結果 */
export interface ModeChangeResult {
  /** 退避用のフォルダ(導入先からの相対パス。末尾に /)。作らなかったら null */
  backupDir: string | null;
  /** 適用の後に導入先にある Karura の版(*.karura.*)と、利用者のファイル */
  karuraCopies: { path: string; originalPath: string }[];
}

/** 適用で使うファイルの操作。テストで、途中の失敗を起こすために差し替える */
export interface FileOperations {
  writeFile: (filePath: string, content: Buffer) => void;
  copyFile: (source: string, destination: string) => void;
  rm: (filePath: string) => void;
  rename: (source: string, destination: string) => void;
}

const NODE_FILE_OPERATIONS: FileOperations = {
  writeFile: (filePath, content) => fs.writeFileSync(filePath, content),
  copyFile: (source, destination) => fs.copyFileSync(source, destination),
  rm: (filePath) => fs.rmSync(filePath),
  rename: (source, destination) => fs.renameSync(source, destination),
};

/** 退避用のフォルダ(末尾に /) */
export const backupDirOf = (stamp: string) => `${BACKUP_DIR}/${stamp}/`;

/**
 * 退避用のフォルダの中のパス。Claude Code が退避したスキルや CLAUDE.md を本物として読み込まないよう、
 * 名前が .claude のフォルダと CLAUDE.md のファイルは、名前の後ろに .bk を付ける(仕様書 §4.6)
 */
export function toBackupPath(relativePath: string): string {
  const segments = relativePath.split('/');
  return segments
    .map((segment, index) => (segment === '.claude' || (segment === 'CLAUDE.md' && index === segments.length - 1) ? `${segment}.bk` : segment))
    .join('/');
}

interface Operations {
  /** 退避用のフォルダへ写す、利用者のファイル */
  backups: string[];
  writes: { path: string; content: Buffer; executable: boolean }[];
  deletes: string[];
  /** 退避用のフォルダへ移す成果物 */
  moves: string[];
  manifestFiles: Record<string, string>;
  karuraCopies: { path: string; originalPath: string }[];
}

function buildOperations(plan: ModeChangePlan, answers: ModeChangeAnswers): Operations {
  const operations: Operations = { backups: [], writes: [], deletes: [], moves: [], manifestFiles: {}, karuraCopies: [] };
  // 台帳に、Karura の版のハッシュを記録する
  const record = (filePath: string, content: Buffer) => {
    operations.manifestFiles[filePath] = sha256(content);
  };
  const write = (filePath: string, file: { content: Buffer; executable: boolean }) => {
    operations.writes.push({ path: filePath, content: file.content, executable: file.executable });
    record(filePath, file.content);
  };
  if (conflictsOf(plan).length > 0 && answers.conflicts === undefined) throw new Error('The answer for the conflicts is missing.');
  // 利用者のファイルを残し、Karura の版を *.karura.* として横に置く。同じ内容の *.karura.* が既にあれば書かない
  const keepUserFile = (originalPath: string, newFile: ComposedFile) => {
    const copyPath = toKaruraCopyPath(originalPath);
    if (plan.observed.get(copyPath) === sha256(newFile.content)) record(copyPath, newFile.content);
    else write(copyPath, newFile);
    operations.karuraCopies.push({ path: copyPath, originalPath });
  };
  // 前回「残す」を選んで置いた *.karura.* が、導入先にまだある元のファイル
  const pendingCopies = new Set(plan.karuraCopies.filter((copy) => copy.exists).map((copy) => copy.originalPath));
  for (const file of plan.files) {
    const { newFile } = file;
    if (file.action === 'delete') operations.deletes.push(file.path);
    else if (file.action === 'skip') record(file.path, newFile!.content);
    else if (file.action !== 'conflict') write(file.path, newFile!);
    else if (answers.conflicts === 'overwrite') {
      // 上書き: 利用者のファイルを退避してから、Karura の版を書く。新しいモードで使わないファイル(ケース 10)は消す
      operations.backups.push(file.path);
      if (newFile) write(file.path, newFile);
      else operations.deletes.push(file.path);
    } else if (newFile) {
      // 残す: Karura の版を *.karura.* として横に置く。ただし Karura の版が変わらないもの(modified-same)は、
      // 前回置いた *.karura.* がまだあれば、そのまま置いておく。無ければ何も置かず、台帳に Karura の版のハッシュを記録して、
      // 以後のモード変更でも修正したファイルと判定できるようにする(仕様書 §7.4)
      if (file.reason === 'modified-same' && !pendingCopies.has(file.path)) record(file.path, newFile.content);
      else keepUserFile(file.path, newFile);
    }
    // 残す: 新しいモードで使わないファイル(ケース 10)は、以後は利用者のファイルとして扱うので、何もしない
  }
  for (const copy of plan.karuraCopies) {
    if (!copy.exists) continue;
    if (copy.modified) operations.backups.push(copy.path);
    const kept = copy.fate === 'depends-on-answer' && answers.conflicts === 'keep';
    if (!kept) operations.deletes.push(copy.path);
  }
  const { settings } = plan;
  if (settings?.action === 'create' || settings?.action === 'merge') write(SETTINGS_FILE, settings);
  else if (settings?.action === 'skip') record(SETTINGS_FILE, settings.content);
  if (answers.moveUnusedArtifacts) operations.moves.push(...plan.artifacts.unused.map(({ path: artifactPath }) => artifactPath));
  return operations;
}

// 確認の間に、計画のときに読んだファイルが変わっていれば止める(仕様書 §9.5)。
// 使わなくなる成果物は、移すと答えたときだけ確かめる。移さなければ、その場に残すだけで触らないため
function assertUnchangedSincePlan(plan: ModeChangePlan, answers: ModeChangeAnswers): void {
  const untouched = new Set(answers.moveUnusedArtifacts ? [] : plan.artifacts.unused.map(({ path: artifactPath }) => artifactPath));
  const changed = [...plan.observed]
    .filter(([relativePath, hash]) => !untouched.has(relativePath) && readCurrentFile(plan.targetDir, relativePath).hash !== hash)
    .map(([relativePath]) => relativePath);
  if (changed.length === 0) return;
  throw new KaruraError('The following files changed while you were answering:', [
    ...changed.map((relativePath) => `  ${relativePath}`),
    'Run the same command again, and check the new plan.',
  ]);
}

// 適用で触るすべてのパスについて、書き込めるかを確かめる(仕様書 §9.4)
function assertWritable(plan: ModeChangePlan, operations: Operations, backupDir: string | null): void {
  const { targetDir } = plan;
  const problems = new Map<string, string>();
  const check = (relativePath: string, { removes = false } = {}) => {
    if (problems.has(relativePath)) return;
    const absolutePath = path.join(targetDir, relativePath);
    const reason =
      findUnwritableReason(targetDir, relativePath) ??
      findWritePermissionReason(targetDir, absolutePath) ??
      // 消す・移すには、ファイルのあるフォルダへの書き込みの権限が要る
      (removes ? findWritePermissionReason(targetDir, path.dirname(absolutePath)) : null);
    if (reason) problems.set(relativePath, reason);
  };
  for (const { path: writePath } of operations.writes) check(writePath);
  for (const removedPath of [...operations.deletes, ...operations.moves]) check(removedPath, { removes: true });
  for (const statePath of STATE_FILES) check(statePath);
  if (backupDir !== null) {
    const reason = findUnwritableReason(targetDir, backupDir.slice(0, -1)) ?? findWritePermissionReason(targetDir, path.join(targetDir, backupDir));
    if (reason) problems.set(backupDir, reason);
  }
  if (problems.size === 0) return;
  throw new KaruraError('Cannot change the mode because the following files cannot be written:', [
    ...[...problems].map(([problemPath, reason]) => `  ${problemPath} (${reason})`),
    'Fix or remove them, then run again.',
  ]);
}

function nextStepFor(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  if (code === 'EBUSY' || code === 'EPERM') return 'Close any app that is using the file, then run the same command again to finish.';
  if (code === 'ENOSPC') return 'Free up disk space, then run the same command again to finish.';
  return 'Run the same command again to finish.';
}

// 消したことで空になったフォルダを、導入先の直下に達するか、空でないフォルダに当たるまで消す
function removeEmptyParents(targetDir: string, filePath: string): void {
  let dir = path.dirname(filePath);
  while (relativePathInside(targetDir, dir) && fs.readdirSync(dir).length === 0) {
    fs.rmdirSync(dir);
    dir = path.dirname(dir);
  }
}

/**
 * 確認の答えに従って計画を適用する。書き込む前に、確認の間にファイルが変わっていないか(§9.5)と、
 * 書き込めるか(§9.4)を確かめ、だめなら何も変えずに KaruraError を投げる。
 * 途中で失敗したら、その場で止め、書き終えたものは元に戻さずに KaruraError を投げる(§9.6)
 */
export function applyModeChange(
  plan: ModeChangePlan,
  answers: ModeChangeAnswers,
  { stamp, fileOperations = NODE_FILE_OPERATIONS }: { stamp: string; fileOperations?: FileOperations },
): ModeChangeResult {
  const { targetDir } = plan;
  const operations = buildOperations(plan, answers);
  const needsBackup = operations.backups.length > 0 || operations.moves.length > 0;
  const backupDir = needsBackup ? backupDirOf(stamp) : null;
  assertUnchangedSincePlan(plan, answers);
  assertWritable(plan, operations, backupDir);

  const absolute = (relativePath: string) => path.join(targetDir, relativePath);
  const toBackup = (relativePath: string) => path.join(targetDir, backupDir!, toBackupPath(relativePath));
  let backupFinished = false;
  // 導入先のファイル(Karura のファイル・成果物・台帳)を 1 つでも書いた・消した・移したか(仕様書 §9.1)。
  // 各操作が成功した直後に立てる。操作の前に立てると、最初の操作で失敗したとき、何も変えていないのに変えたと示してしまう
  let changed = false;
  const run = (verb: string, relativePath: string, operation: () => void) => {
    try {
      operation();
    } catch (error) {
      // 退避の途中で失敗したときは、すべてを写せていないので、退避用のフォルダの行を出さない
      const backupExists = backupFinished && backupDir !== null && fs.existsSync(path.join(targetDir, backupDir));
      throw new KaruraError(
        'Could not finish changing the mode.',
        [
          `  Could not ${verb} ${relativePath}: ${describeError(error)}`,
          ...(backupExists ? [`Your files are backed up in ${backupDir}.`] : []),
          nextStepFor(error),
        ],
        { changed },
      );
    }
  };
  const ensureParent = (filePath: string) => fs.mkdirSync(path.dirname(filePath), { recursive: true });

  // 1. 退避: 上書き・削除する利用者のファイルと、今の台帳を写す
  if (backupDir !== null) {
    for (const backupPath of [...operations.backups, MANIFEST_FILE]) {
      run('back up', backupPath, () => {
        ensureParent(toBackup(backupPath));
        fileOperations.copyFile(absolute(backupPath), toBackup(backupPath));
      });
    }
  }
  backupFinished = true;
  // 2. 書き込み
  for (const { path: writePath, content, executable } of operations.writes) {
    run('write', writePath, () => {
      ensureParent(absolute(writePath));
      fileOperations.writeFile(absolute(writePath), content);
      changed = true;
      if (executable) addExecutePermission(absolute(writePath));
    });
  }
  // 3. 削除
  for (const deletePath of operations.deletes) {
    run('delete', deletePath, () => {
      fileOperations.rm(absolute(deletePath));
      changed = true;
      removeEmptyParents(targetDir, absolute(deletePath));
    });
  }
  // 4. 成果物の移動
  for (const movePath of operations.moves) {
    run('move', movePath, () => {
      ensureParent(toBackup(movePath));
      fileOperations.rename(absolute(movePath), toBackup(movePath));
      changed = true;
    });
  }
  // 5. 台帳。新しいモードとハッシュを、最後に 1 回で書く。途中で止まったときは台帳が前のモードのまま残り、
  // もう一度実行すれば同じ手順が動く(仕様書 §7.10)
  const manifestFiles = Object.fromEntries(Object.entries(operations.manifestFiles).sort(([a], [b]) => compareCodePoints(a, b)));
  run('write', MANIFEST_FILE, () => fileOperations.writeFile(absolute(MANIFEST_FILE), manifestContent(plan.to.id, manifestFiles)));
  return { backupDir, karuraCopies: operations.karuraCopies };
}
