// 導入済みのプロジェクトのモードを変える(仕様書 §7)。今の init.ts と同じく、計画と適用を分ける。
// - planModeChange: 何も書かずに、Karura のファイルと成果物の判定をすべて行った計画を返す
// - applyModeChange: 確認の答えを受け取り、計画を適用する
import fs from 'node:fs';
import path from 'node:path';
import {
  PACKAGE_NAME,
  PACKAGE_ROOT,
  VERSION,
  compareCodePoints,
  composeMode,
  escapeRegExp,
  findMode,
  formatMode,
  listFilesUnder,
  loadModes,
  skillFile,
  skillOf,
  toLfText,
  type ComposedFile,
  type Composition,
  type ModeDefinition,
} from './compose.ts';
import { createUnifiedDiff } from './diff.ts';
import { KaruraError, messageOf } from './errors.ts';
import {
  SETTINGS_FILE,
  addExecutePermission,
  findUnwritableReason,
  findWritePermissionReason,
  mergeSettings,
  relativePathInside,
  sha256,
  toKaruraCopyPath,
} from './init.ts';
import {
  BACKUP_DIR,
  KARURA_DIR,
  MANIFEST_FILE,
  REPORTS_DIR,
  STATE_FILES,
  manifestContent,
  readManifest,
  type Manifest,
} from './project-state.ts';

const ARTIFACTS_DIR = 'docs';
// ファイルの位置に、フォルダやシンボリックリンクなど、ファイルでないものがあるときの、ハッシュの代わりの印
const NOT_A_FILE = 'not-a-regular-file';

/** 全モード共通の免責の文言(仕様書 §7.8)。ここにだけ定義する */
export const DISCLAIMER =
  'KARURA does not recreate existing artifacts. Artifacts made in the previous mode may not fit the skills of the new mode.\n' +
  'Reviewing and recreating artifacts is up to you.';

/** Karura のファイルへの操作(仕様書 §7.3) */
export type FileAction = 'create' | 'restore' | 'overwrite' | 'skip' | 'delete' | 'merge' | 'conflict';
/**
 * 確認の対象になった理由。user-created: ケース 3 / modified: ケース 6 / modified-same: ケース 7 と、
 * 前回「残す」を選び、そのときから Karura の版が変わらないもの(仕様書 §7.4)/ modified-unused: ケース 10
 */
export type ConflictReason = 'user-created' | 'modified' | 'modified-same' | 'modified-unused';

/** 確認の対象のファイルの、差分のレポート(仕様書 §7.7)の元。差分は、表示するときに作る */
interface DiffSource {
  karuraContent: Buffer;
  karuraLabel: string;
  /** 利用者のファイルの中身。ファイルでないもの(フォルダ 等)なら null */
  userContent: Buffer | null;
  userLabel: string;
}

/** Karura のファイル 1 つの判定 */
export interface PlannedFile {
  path: string;
  action: Exclude<FileAction, 'merge'>;
  reason?: ConflictReason;
  /** 確認の対象のとき、差分のレポートの元 */
  diffSource?: DiffSource;
  /** 新しいモードの版。新しいモードで使わないファイル(delete・modified-unused)には無い */
  newFile?: ComposedFile | undefined;
}

/**
 * 前回「残す」を選んで置いた Karura の版(*.karura.*)の判定(仕様書 §7.4)。fate は、元のファイルの判定で決まる扱い。
 * depends-on-answer: 元のファイルの確認の答えで決まる(残すなら置いておくか書き直し、上書きなら消す)/ delete: 消す
 */
export interface PlannedKaruraCopy {
  path: string;
  /** 利用者のファイルのパス */
  originalPath: string;
  exists: boolean;
  /** 台帳のハッシュと違う(利用者が修正した) */
  modified: boolean;
  fate: 'depends-on-answer' | 'delete';
}

/** .claude/settings.json の判定。足りない設定だけを足す */
export interface PlannedSettings {
  action: 'create' | 'merge' | 'skip';
  content: Buffer;
  executable: boolean;
}

/** 成果物のファイル(missing では、SKILL.md に書かれた出力パス) */
export interface PlannedArtifact {
  path: string;
  /** 成果物フローの箱の名前 */
  name: string;
  /** 作るスキル(changed・missing のとき) */
  skill?: string;
}

/** モードの変更の計画 */
export interface ModeChangePlan {
  targetDir: string;
  from: ModeDefinition;
  to: ModeDefinition;
  /** Karura のファイルの判定。パスの辞書順。*.karura.* と settings.json は含めない */
  files: PlannedFile[];
  karuraCopies: PlannedKaruraCopy[];
  /** 新しいモードに settings.json が無ければ null */
  settings: PlannedSettings | null;
  /** 成果物。導入先の各ファイルは、1 つの成果物にだけ割り当てるので、同じパスは 2 回現れない */
  artifacts: {
    /** 使わなくなる成果物 */
    unused: PlannedArtifact[];
    /** 作り方が変わる成果物 */
    changed: PlannedArtifact[];
    /** まだ無い成果物 */
    missing: PlannedArtifact[];
  };
  /** 計画のときに読んだファイルのハッシュ(無ければ null)。適用の前に、確認の間に変わっていないかを確かめる(§9.5) */
  observed: Map<string, string | null>;
}

/** 計画のうち、表示する Karura のファイルの操作 */
export interface PlannedOperation {
  path: string;
  action: FileAction;
  reason?: ConflictReason;
}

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

// ---------------------------------------------------------------- 前提条件(仕様書 §7.1)

/**
 * モードを変える導入先の導入記録を読む。導入したときと今のパッケージのバージョンが違えば、KaruraError を投げる。
 * 前回 Karura が書いた中身は、同じバージョンのパッケージで前のモードを合成し直して得るため(仕様書 §7.1 の 4)
 */
export function readManifestForModeChange(targetDir: string, modeList = loadModes()): Manifest {
  const manifest = readManifest(targetDir, modeList);
  if (manifest.karuraVersion !== VERSION) {
    throw new KaruraError(`This project was installed with KARURA ${manifest.karuraVersion}, but you are running KARURA ${VERSION}.`, [
      `To change the mode, first install the same version: npm install -g ${PACKAGE_NAME}@${manifest.karuraVersion}`,
    ]);
  }
  return manifest;
}

// ---------------------------------------------------------------- 導入先のファイル

interface CurrentFile {
  exists: boolean;
  /** ファイルの中身。ファイルでないもの(フォルダ・シンボリックリンク 等)なら null */
  content: Buffer | null;
  /** ハッシュ。無ければ null、ファイルでないものなら NOT_A_FILE */
  hash: string | null;
}

function readCurrentFile(targetDir: string, relativePath: string): CurrentFile {
  const absolutePath = path.join(targetDir, relativePath);
  const stat = fs.lstatSync(absolutePath, { throwIfNoEntry: false });
  if (!stat) return { exists: false, content: null, hash: null };
  if (!stat.isFile()) return { exists: true, content: null, hash: NOT_A_FILE };
  const content = fs.readFileSync(absolutePath);
  return { exists: true, content, hash: sha256(content) };
}

const isSameContent = (current: CurrentFile, file: ComposedFile | undefined) =>
  current.content !== null && file !== undefined && current.content.equals(file.content);

// ---------------------------------------------------------------- 成果物(仕様書 §7.5)

interface ModeArtifact {
  name: string;
  skill: string;
  outputPaths: string[];
  patterns: RegExp[];
}

/**
 * スキルの SKILL.md の「outputする成果物」の表から、各行の最初のセルにあるインラインコードのうち、
 * docs/ で始まるものを読む(scripts/generate-artifact-list.py と同じ読み方)
 */
export function readOutputPaths(skillMd: Buffer | string): string[] {
  const paths: string[] = [];
  let inside = false;
  for (const line of toLfText(skillMd).split('\n')) {
    if (line.startsWith('## ')) {
      inside = /(アウトプット|output)する成果物/i.test(line);
      continue;
    }
    const cell = inside ? /^\|\s*`([^`]+)`/.exec(line)?.[1] : undefined;
    if (cell?.startsWith(`${ARTIFACTS_DIR}/`)) paths.push(cell);
  }
  return paths;
}

// 出力パスの <…> の部分に、/ を含まない 1 文字以上の任意の文字列が入るファイルに当てはまる正規表現
const toOutputPattern = (outputPath: string) => new RegExp(`^${outputPath.split(/<[^<>]+>/).map(escapeRegExp).join('[^/]+')}$`);

// モードの成果物を、成果物フローの箱の並びで返す。スキルと対応づかない箱と、出力パスの無いスキルは含めない
function listModeArtifacts(composition: Composition): ModeArtifact[] {
  const contentOf = new Map(composition.files.map((file) => [file.path, file.content]));
  const artifacts: ModeArtifact[] = [];
  for (const { name } of composition.boxes) {
    const skill = composition.skillOfArtifact.get(name);
    if (skill === undefined || artifacts.some((artifact) => artifact.name === name)) continue;
    // 箱に載っているスキルは、そのモードで使うスキルなので、合成結果に SKILL.md がある
    const outputPaths = readOutputPaths(contentOf.get(skillFile(skill))!);
    if (outputPaths.length > 0) artifacts.push({ name, skill, outputPaths, patterns: outputPaths.map(toOutputPattern) });
  }
  return artifacts;
}

// スキルのフォルダ配下のファイルが、新旧のモードで違うか
function hasSkillChanged(oldComposition: Composition, newComposition: Composition, oldSkill: string, newSkill: string): boolean {
  if (oldSkill !== newSkill) return true;
  const filesOf = (composition: Composition) => composition.files.filter((file) => skillOf(file.path) === newSkill);
  const oldFiles = filesOf(oldComposition);
  const newFiles = filesOf(newComposition);
  return oldFiles.length !== newFiles.length || oldFiles.some((file, index) => file.path !== newFiles[index]!.path || !file.content.equals(newFiles[index]!.content));
}

// 導入先の docs/ 配下のファイルを、導入先からの相対パスで並べる。シンボリックリンクは含めない
function listProjectArtifactFiles(targetDir: string): string[] {
  const artifactsDir = path.join(targetDir, ARTIFACTS_DIR);
  if (!fs.lstatSync(artifactsDir, { throwIfNoEntry: false })?.isDirectory()) return [];
  return listFilesUnder(artifactsDir).files.map((file) => `${ARTIFACTS_DIR}/${file}`);
}

function planArtifacts(
  targetDir: string,
  oldComposition: Composition,
  newComposition: Composition,
  karuraPaths: ReadonlySet<string>,
): ModeChangePlan['artifacts'] {
  const oldArtifacts = listModeArtifacts(oldComposition);
  const newArtifacts = listModeArtifacts(newComposition);
  const newNames = new Set(newArtifacts.map(({ name }) => name));
  // 新しいモードの成果物を先に、今のモードにだけある成果物をその後に並べる
  const candidates = [...newArtifacts, ...oldArtifacts.filter(({ name }) => !newNames.has(name))];
  const assigned = new Map<string, string[]>(candidates.map(({ name }) => [name, []]));
  for (const file of listProjectArtifactFiles(targetDir)) {
    // 成果物フローなど、Karura が置いたファイルは成果物ではない
    if (karuraPaths.has(file)) continue;
    // 完全に一致するものを先にする。<…> を含むパスは、ほかの成果物のファイルにも当てはまることがあるため
    const artifact =
      candidates.find(({ outputPaths }) => outputPaths.includes(file)) ??
      candidates.find(({ patterns }) => patterns.some((pattern) => pattern.test(file)));
    if (artifact) assigned.get(artifact.name)!.push(file);
  }

  const result: ModeChangePlan['artifacts'] = { unused: [], changed: [], missing: [] };
  for (const artifact of candidates) {
    const files = assigned.get(artifact.name)!;
    const oldArtifact = oldArtifacts.find(({ name }) => name === artifact.name);
    if (!newNames.has(artifact.name)) {
      result.unused.push(...files.map((file) => ({ path: file, name: artifact.name })));
    } else if (files.length === 0) {
      result.missing.push(...artifact.outputPaths.map((outputPath) => ({ path: outputPath, name: artifact.name, skill: artifact.skill })));
    } else if (oldArtifact && hasSkillChanged(oldComposition, newComposition, oldArtifact.skill, artifact.skill)) {
      result.changed.push(...files.map((file) => ({ path: file, name: artifact.name, skill: artifact.skill })));
    }
  }
  return result;
}

// ---------------------------------------------------------------- 計画(仕様書 §7.3〜§7.5)

/**
 * 何も書かずに、今のモード(導入記録の mode)から toMode へ変えるときの計画を作る。
 * 合成に失敗したときは ComposeError を、settings.json が JSON として読めなければ KaruraError を投げる
 */
export function planModeChange(
  targetDir: string,
  toMode: string,
  { manifest, packageRoot = PACKAGE_ROOT }: { manifest: Manifest; packageRoot?: string },
): ModeChangePlan {
  const fromMode = manifest.mode;
  const modeList = loadModes(packageRoot);
  const oldComposition = composeMode(fromMode, packageRoot);
  const newComposition = composeMode(toMode, packageRoot, oldComposition.base);
  const oldFiles = new Map(oldComposition.files.map((file) => [file.path, file]));
  const newFiles = new Map(newComposition.files.map((file) => [file.path, file]));
  const observed = new Map<string, string | null>();
  const readObserved = (relativePath: string) => {
    const current = readCurrentFile(targetDir, relativePath);
    observed.set(relativePath, current.hash);
    return current;
  };

  // 台帳にある *.karura.* は、元のパスが新旧どちらかのモードの合成結果にあれば、Karura の版とみなす
  const originalOfCopy = new Map([...oldFiles.keys(), ...newFiles.keys()].map((original) => [toKaruraCopyPath(original), original]));
  const isKaruraCopy = (relativePath: string) => !oldFiles.has(relativePath) && !newFiles.has(relativePath) && originalOfCopy.has(relativePath);
  const targets = [...new Set([...Object.keys(manifest.files), ...newFiles.keys()])]
    .filter((target) => !target.startsWith(KARURA_DIR) && target !== SETTINGS_FILE && !isKaruraCopy(target))
    .sort(compareCodePoints);

  const files: PlannedFile[] = [];
  for (const target of targets) {
    const recordedHash = manifest.files[target];
    const newFile = newFiles.get(target);
    const current = readObserved(target);
    const conflict = (reason: ConflictReason): PlannedFile => {
      // 3 は新しいモードの版と、6・10 は今のモードで Karura が書いた版と比べる(仕様書 §7.7)。
      // 7 は、Karura が前回書いた版と新しいモードの版が同じなので、新しいモードの版と比べる
      const karuraFile = reason === 'user-created' || reason === 'modified-same' ? newFile : oldFiles.get(target);
      const karuraLabel = reason === 'user-created' ? `${target} (KARURA's version for the ${toMode} mode)` : `${target} (written by KARURA in the ${fromMode} mode)`;
      const diffSource = { karuraContent: karuraFile?.content ?? Buffer.alloc(0), karuraLabel, userContent: current.content, userLabel: `${target} (your file)` };
      return { path: target, action: 'conflict', reason, diffSource, newFile };
    };
    // 新しいモードの版が、Karura が前回書いた版と同じか。比べるのはファイルごとの中身で、パッケージのバージョンではない
    const isUnchangedSince = (hash: string | undefined) => newFile !== undefined && hash === sha256(newFile.content);
    if (recordedHash === undefined) {
      if (!newFile) continue;
      if (!current.exists) files.push({ path: target, action: 'create', newFile }); // ケース 1
      else if (isSameContent(current, newFile)) files.push({ path: target, action: 'skip', newFile }); // ケース 2
      else if (current.content !== null && isUnchangedSince(manifest.files[toKaruraCopyPath(target)])) {
        // ケース 3 のうち、前回「残す」を選び、そのとき置いた *.karura.* から Karura の版が変わらないもの(仕様書 §7.4)。
        // Karura の版は変わらないが、利用者のファイルが Karura の版と違うので、ケース 7 と同じく確認する
        files.push(conflict('modified-same'));
      } else files.push(conflict('user-created')); // ケース 3
    } else if (newFile) {
      if (!current.exists) files.push({ path: target, action: 'restore', newFile }); // ケース 8
      else if (isSameContent(current, newFile)) files.push({ path: target, action: 'skip', newFile }); // ケース 4
      else if (current.hash === recordedHash) files.push({ path: target, action: 'overwrite', newFile }); // ケース 5
      else if (current.content !== null && isUnchangedSince(recordedHash)) files.push(conflict('modified-same')); // ケース 7
      else files.push(conflict('modified')); // ケース 6
    } else if (current.exists) {
      if (current.hash === recordedHash) files.push({ path: target, action: 'delete' }); // ケース 9
      else files.push(conflict('modified-unused')); // ケース 10
    }
    // ケース 11(台帳にあり、今も新も無い)は、台帳から外すだけなので計画に載せない
  }

  const fileOf = new Map(files.map((file) => [file.path, file]));
  const fateOf = (originalPath: string): PlannedKaruraCopy['fate'] => {
    const original = fileOf.get(originalPath);
    // 元のファイルが新しいモードにもある確認の対象なら、残すか上書きするかで決まる
    if (original?.action === 'conflict' && original.reason !== 'modified-unused') return 'depends-on-answer';
    return 'delete';
  };
  const karuraCopies: PlannedKaruraCopy[] = Object.keys(manifest.files)
    .filter(isKaruraCopy)
    .sort(compareCodePoints)
    .map((copyPath) => {
      const current = readObserved(copyPath);
      const originalPath = originalOfCopy.get(copyPath)!;
      return { path: copyPath, originalPath, exists: current.exists, modified: current.exists && current.hash !== manifest.files[copyPath], fate: fateOf(originalPath) };
    });

  let settings: PlannedSettings | null = null;
  const newSettings = newFiles.get(SETTINGS_FILE);
  if (newSettings) {
    const current = readObserved(SETTINGS_FILE);
    // ファイルでないもの(フォルダ等)があれば、書き込めないとして適用の前に止まる(仕様書 §9.4)
    if (current.content === null) settings = { action: 'create', content: newSettings.content, executable: newSettings.executable };
    else {
      const merged = mergeSettings(newSettings.content, current.content);
      // 利用者の設定を失わないよう、JSON として読めなければ、計画を作る前に止める(仕様書 §9.3)
      if (!merged) throw new KaruraError(`${SETTINGS_FILE} is broken: not valid JSON.`, ['Fix the JSON in the file, then run again.']);
      settings = { ...merged, executable: newSettings.executable };
    }
  }

  const karuraPaths = new Set([...oldFiles.keys(), ...newFiles.keys(), ...Object.keys(manifest.files)]);
  const artifacts = planArtifacts(targetDir, oldComposition, newComposition, karuraPaths);
  for (const { path: artifactPath } of artifacts.unused) readObserved(artifactPath);

  return {
    targetDir,
    from: findMode(modeList, fromMode),
    to: findMode(modeList, toMode),
    files,
    karuraCopies,
    settings,
    artifacts,
    observed,
  };
}

/** 今のモードと同じモードを指定したときの、空の計画 */
export function emptyPlan(targetDir: string, mode: ModeDefinition): ModeChangePlan {
  return {
    targetDir,
    from: mode,
    to: mode,
    files: [],
    karuraCopies: [],
    settings: null,
    artifacts: { unused: [], changed: [], missing: [] },
    observed: new Map(),
  };
}

/** 確認の対象のファイル */
export const conflictsOf = (plan: ModeChangePlan) => plan.files.filter((file) => file.action === 'conflict');

/** 確認の対象のファイルの、差分のレポートに書く統一差分。利用者のファイルの位置にファイルでないものがあれば空 */
export function diffOf(file: PlannedFile): string {
  const source = file.diffSource;
  if (!source || source.userContent === null) return '';
  return createUnifiedDiff(source.karuraContent, source.userContent, source.karuraLabel, source.userLabel);
}

/** 計画のうち、表示する Karura のファイルの操作。skip も含む。パスの辞書順 */
export function listPlannedOperations(plan: ModeChangePlan): PlannedOperation[] {
  const operations: PlannedOperation[] = plan.files.map(({ path: filePath, action, reason }) => ({ path: filePath, action, ...(reason ? { reason } : {}) }));
  // 確認の答えによって変わる *.karura.* は、元のファイルの確認に含まれるので示さない
  for (const copy of plan.karuraCopies) {
    if (copy.fate === 'delete' && copy.exists) operations.push({ path: copy.path, action: 'delete' });
  }
  if (plan.settings) operations.push({ path: SETTINGS_FILE, action: plan.settings.action });
  return operations.sort((a, b) => compareCodePoints(a.path, b.path));
}

/** --dry-run --json で出す計画(仕様書 §7.12) */
export function toPlanJson(plan: ModeChangePlan) {
  const diffs = new Map(conflictsOf(plan).map((file) => [file.path, diffOf(file)]));
  return {
    from: { id: plan.from.id, label: plan.from.label },
    to: { id: plan.to.id, label: plan.to.label, notice: plan.to.notice },
    files: listPlannedOperations(plan).map((operation) => (operation.reason ? { ...operation, diff: diffs.get(operation.path) ?? '' } : operation)),
    artifacts: plan.artifacts,
    disclaimer: DISCLAIMER.replaceAll('\n', ' '),
  };
}

// ---------------------------------------------------------------- 差分のレポート(仕様書 §7.7)

/** 退避用のフォルダ(末尾に /) */
export const backupDirOf = (stamp: string) => `${BACKUP_DIR}/${stamp}/`;
const reportPathOf = (stamp: string) => `${REPORTS_DIR}/mode-change-${stamp}.diff`;

// 実行した端末の現地時刻の、年・月・日・時・分・秒(月以降は 2 桁)
const dateParts = (now: Date) =>
  [now.getFullYear(), now.getMonth() + 1, now.getDate(), now.getHours(), now.getMinutes(), now.getSeconds()].map((value) =>
    String(value).padStart(2, '0'),
  );

/**
 * 差分のレポートと退避用のフォルダに使う日時(YYYYMMDD-HHmmss)。
 * 同じ名前のレポートか退避用のフォルダがあれば、末尾に -2・-3… を付ける
 */
export function chooseStamp(targetDir: string, now = new Date()): string {
  const [year, month, day, hours, minutes, seconds] = dateParts(now);
  const base = `${year}${month}${day}-${hours}${minutes}${seconds}`;
  const isTaken = (stamp: string) => fs.existsSync(path.join(targetDir, reportPathOf(stamp))) || fs.existsSync(path.join(targetDir, BACKUP_DIR, stamp));
  let stamp = base;
  for (let suffix = 2; isTaken(stamp); suffix++) stamp = `${base}-${suffix}`;
  return stamp;
}

/**
 * 確認の対象のファイルの差分を、レポートに書く。書いたレポートのパス(導入先からの相対パス)を返す。
 * 確認の対象が無ければ書かずに null を返す
 */
export function writeReport(plan: ModeChangePlan, stamp: string, now = new Date()): string | null {
  const conflicts = conflictsOf(plan);
  if (conflicts.length === 0) return null;
  const reportPath = reportPathOf(stamp);
  const [year, month, day, hours, minutes, seconds] = dateParts(now);
  const header = [
    '# KARURA mode change diff report',
    `# From: ${formatMode(plan.from)}`,
    `# To: ${formatMode(plan.to)}`,
    `# KARURA version: ${VERSION}`,
    `# Created: ${year}-${month}-${day} ${hours}:${minutes}:${seconds}`,
    '',
  ].join('\n');
  const absolutePath = path.join(plan.targetDir, reportPath);
  try {
    fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
    fs.writeFileSync(absolutePath, `${header}\n${conflicts.map(diffOf).join('\n')}`);
  } catch (error) {
    throw new KaruraError(`Cannot write the diff report: ${describeError(error)}`, [
      `  ${reportPath}`,
      `Make ${REPORTS_DIR}/ writable, then run again.`,
    ]);
  }
  return reportPath;
}

// ---------------------------------------------------------------- 適用(仕様書 §7.9)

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

// OS のエラーを「EBUSY: resource busy or locked」の形で示す
function describeError(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  const message = messageOf(error);
  return code && message.startsWith(`${code}:`) ? message.split(', ')[0]! : message;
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
  let changed = false;
  const run = (verb: string, relativePath: string, operation: () => void) => {
    try {
      operation();
    } catch (error) {
      // 退避の途中で失敗したときは、すべてを写せていないので、退避用のフォルダの行を出さない
      const backupExists = changed && backupDir !== null && fs.existsSync(path.join(targetDir, backupDir));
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
  changed = true;
  // 2. 書き込み
  for (const { path: writePath, content, executable } of operations.writes) {
    run('write', writePath, () => {
      ensureParent(absolute(writePath));
      fileOperations.writeFile(absolute(writePath), content);
      if (executable) addExecutePermission(absolute(writePath));
    });
  }
  // 3. 削除
  for (const deletePath of operations.deletes) {
    run('delete', deletePath, () => {
      fileOperations.rm(absolute(deletePath));
      removeEmptyParents(targetDir, absolute(deletePath));
    });
  }
  // 4. 成果物の移動
  for (const movePath of operations.moves) {
    run('move', movePath, () => {
      ensureParent(toBackup(movePath));
      fileOperations.rename(absolute(movePath), toBackup(movePath));
    });
  }
  // 5. 台帳。新しいモードとハッシュを、最後に 1 回で書く。途中で止まったときは台帳が前のモードのまま残り、
  // もう一度実行すれば同じ手順が動く(仕様書 §7.10)
  const manifestFiles = Object.fromEntries(Object.entries(operations.manifestFiles).sort(([a], [b]) => compareCodePoints(a, b)));
  run('write', MANIFEST_FILE, () => fileOperations.writeFile(absolute(MANIFEST_FILE), manifestContent(plan.to.id, manifestFiles)));
  return { backupDir, karuraCopies: operations.karuraCopies };
}
