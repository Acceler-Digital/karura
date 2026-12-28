// モードを変えるときに、導入先の成果物を分ける(仕様書 §7.5)。使わなくなる・作り方が変わる・まだ無い成果物を見つける
import fs from 'node:fs';
import path from 'node:path';
import { skillFile, skillOf, type Composition } from '../composition/compose.ts';
import { listFilesUnder } from '../file-paths.ts';
import { escapeRegExp, toLfText } from '../text.ts';

const ARTIFACTS_DIR = 'docs';

/** 成果物のファイル(missing では、SKILL.md に書かれた出力パス) */
export interface PlannedArtifact {
  path: string;
  /** 成果物フローの箱の名前 */
  name: string;
  /** 作るスキル(changed・missing のとき) */
  skill?: string;
}

/** 成果物の判定。導入先の各ファイルは、1 つの成果物にだけ割り当てるので、同じパスは 2 回現れない */
export interface ArtifactPlan {
  /** 使わなくなる成果物 */
  unused: PlannedArtifact[];
  /** 作り方が変わる成果物 */
  changed: PlannedArtifact[];
  /** まだ無い成果物 */
  missing: PlannedArtifact[];
}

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

// モードの成果物を、成果物フローの箱の並びで返す。スキルと対応づかない箱と、出力パスの無いスキルは含めない。
// 出力パスはスキルごとに決まるので、1 つのスキルに対応づく箱が複数あれば、先に現れる箱の名前で 1 つにまとめる。
// 箱ごとに分けると、同じファイルが当てはまる成果物が 2 つでき、2 つ目はファイルがあっても「まだ無い」になる
function listModeArtifacts(composition: Composition): ModeArtifact[] {
  const contentOf = new Map(composition.files.map((file) => [file.path, file.content]));
  const artifacts: ModeArtifact[] = [];
  for (const { name } of composition.boxes) {
    const skill = composition.skillOfArtifact.get(name);
    if (skill === undefined || artifacts.some((artifact) => artifact.skill === skill)) continue;
    // 箱に載っているスキルは、そのモードで使うスキルなので、合成結果に SKILL.md がある
    const outputPaths = readOutputPaths(contentOf.get(skillFile(skill))!);
    if (outputPaths.length > 0) artifacts.push({ name, skill, outputPaths, patterns: outputPaths.map(toOutputPattern) });
  }
  return artifacts;
}

// スキルのファイルのうち、そのモードで使うものの内容を、名前から引けるようにする。
// <スキル>/modes/ には、どのモードで導入しても全モードのファイルが入る。使うのはそのモードのものだけなので、ほかは除き、
// 新旧のモードで見比べられるよう、名前からモード ID を外す
function readSkillFilesInUse({ mode, files }: Composition, skill: string): Map<string, Buffer> {
  const allModesDir = `${path.posix.dirname(skillFile(skill))}/modes/`;
  const modeDir = `${allModesDir}${mode}/`;
  const contents = new Map<string, Buffer>();
  for (const file of files) {
    if (skillOf(file.path) !== skill) continue;
    if (file.path.startsWith(modeDir)) contents.set(allModesDir + file.path.slice(modeDir.length), file.content);
    else if (!file.path.startsWith(allModesDir)) contents.set(file.path, file.content);
  }
  return contents;
}

// 成果物を作るスキルか、そのスキルが使うファイルが、新旧のモードで違うか
function hasSkillChanged(oldComposition: Composition, newComposition: Composition, oldSkill: string, newSkill: string): boolean {
  if (oldSkill !== newSkill) return true;
  const oldFiles = readSkillFilesInUse(oldComposition, oldSkill);
  const newFiles = readSkillFilesInUse(newComposition, newSkill);
  return oldFiles.size !== newFiles.size || [...oldFiles].some(([name, content]) => !newFiles.get(name)?.equals(content));
}

// 導入先の docs/ 配下のファイルを、導入先からの相対パスで並べる。シンボリックリンクは含めない
function listProjectArtifactFiles(targetDir: string): string[] {
  const artifactsDir = path.join(targetDir, ARTIFACTS_DIR);
  if (!fs.lstatSync(artifactsDir, { throwIfNoEntry: false })?.isDirectory()) return [];
  return listFilesUnder(artifactsDir).files.map((file) => `${ARTIFACTS_DIR}/${file}`);
}

/**
 * 導入先の docs/ 配下のファイルを成果物に割り当て、モードを変えると使わなくなる・作り方が変わる・まだ無い成果物に分ける。
 * 成果物と出力パスは、新旧それぞれのモードの成果物フローと SKILL.md から読む。karuraPaths(KARURA が置くファイル)は成果物として数えない
 */
export function planArtifacts(
  targetDir: string,
  oldComposition: Composition,
  newComposition: Composition,
  karuraPaths: ReadonlySet<string>,
): ArtifactPlan {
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

  const result: ArtifactPlan = { unused: [], changed: [], missing: [] };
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
