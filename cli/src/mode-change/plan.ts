// 導入済みのプロジェクトのモードを変える(仕様書 §7)。導入(init/)と同じく、計画と適用を分ける。
// - plan.ts(このファイル): 何も書かずに、Karura のファイルと成果物の判定をすべて行った計画を作る
// - report.ts: 計画を利用者に示す形にする(差分のレポート・--dry-run --json の計画)
// - apply.ts: 確認の答えを受け取り、計画を適用する
import fs from 'node:fs';
import path from 'node:path';
import { composeMode, type ComposedFile } from '../composition/compose.ts';
import { findMode, loadModes, type ModeDefinition } from '../composition/mode-list.ts';
import { PACKAGE_NAME, PACKAGE_ROOT, VERSION } from '../composition/package-info.ts';
import { KaruraError } from '../errors.ts';
import { compareCodePoints } from '../file-paths.ts';
import { toKaruraCopyPath } from '../target-project/karura-copy.ts';
import { KARURA_DIR, readManifest, sha256, type Manifest } from '../target-project/manifest.ts';
import { SETTINGS_FILE, mergeSettings } from '../target-project/settings-merge.ts';
import { planArtifacts, type ArtifactPlan } from './artifacts.ts';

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
  /** 成果物の判定(仕様書 §7.5) */
  artifacts: ArtifactPlan;
  /** 計画のときに読んだファイルのハッシュ(無ければ null)。適用の前に、確認の間に変わっていないかを確かめる(§9.5) */
  observed: Map<string, string | null>;
}

/** 計画のうち、表示する Karura のファイルの操作 */
export interface PlannedOperation {
  path: string;
  action: FileAction;
  reason?: ConflictReason;
}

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

/**
 * 導入先の relativePath にあるものを読む。シンボリックリンクはたどらない。
 * 無ければ exists が false に、ファイルでないもの(フォルダ・シンボリックリンク 等)なら content が null になる
 */
export function readCurrentFile(targetDir: string, relativePath: string): CurrentFile {
  const absolutePath = path.join(targetDir, relativePath);
  const stat = fs.lstatSync(absolutePath, { throwIfNoEntry: false });
  if (!stat) return { exists: false, content: null, hash: null };
  if (!stat.isFile()) return { exists: true, content: null, hash: NOT_A_FILE };
  const content = fs.readFileSync(absolutePath);
  return { exists: true, content, hash: sha256(content) };
}

const isSameContent = (current: CurrentFile, file: ComposedFile | undefined) =>
  current.content !== null && file !== undefined && current.content.equals(file.content);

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
