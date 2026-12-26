// パッケージに同梱したベースとモード別の部品(modes/)から、導入先に書くファイルを合成する(仕様書 §5)。
// 合成は決定論的で、同じパッケージのバージョンと同じモードからは、常にバイト単位で同じファイルができる
import fs from 'node:fs';
import path from 'node:path';
import { KaruraError, messageOf } from '../errors.ts';
import { compareCodePoints, listFilesUnder } from '../file-paths.ts';
import { ArtifactFlowError, readArtifactFlowBoxes, type ArtifactFlowBox } from './artifact-flow.ts';
import { readFrontmatterList } from './frontmatter.ts';
import { MODES_FILE, MODES_DIR, loadModes, type ModeList } from './mode-list.ts';
import { PACKAGE_ROOT, readPackageJson } from './package-info.ts';
import { applyPatch } from './patch.ts';

// 成果物フロー。マスターは、どのモードのものも modes/<モード ID>/ の直下に置く。
// docs/ は導入先のプロジェクトの成果物を置く場所なので、使うモードのものだけを、導入先の docs/ に書く
const ARTIFACT_FLOW_FILE = 'artifact-flow.drawio.svg';
const ARTIFACT_FLOW_TARGETS: ReadonlyMap<string, string> = new Map(
  [ARTIFACT_FLOW_FILE, 'artifact-flow.md'].map((file) => [file, `docs/D0.project-management/${file}`]),
);
const ARTIFACT_FLOW_TARGET = ARTIFACT_FLOW_TARGETS.get(ARTIFACT_FLOW_FILE)!;
const SKILLS_DIR = '.claude/skills/';
const PATCH_EXTENSION = '.patch';
// 部品では、導入先の .claude/ を claude/ と書く。Claude Code が部品のスキルを本物として読み込まないようにするため
const PART_CLAUDE_DIR = 'claude/';

/** 合成した、導入先に書く 1 ファイル */
export interface ComposedFile {
  /** 導入先からの相対パス(区切りは /) */
  path: string;
  content: Buffer;
  /** 書き込んだあとに実行権限を付けるか */
  executable: boolean;
}

/** 成果物フローを読んだ結果。読めなければ、その理由 */
type FlowReading = { boxes: ArtifactFlowBox[] } | { error: ArtifactFlowError };

/** ベースのファイル。1 回の実行で 2 つのモードを合成するとき(モードの変更)に、読み直さずに使い回す */
export interface BaseFiles {
  files: ReadonlyMap<string, ComposedFile>;
  /** ベースの成果物フローを読んだ結果。初めて使うときに読む */
  flow?: FlowReading;
}

/** 合成の結果 */
export interface Composition {
  /** 導入先に書くファイル。パスの辞書順(Unicode のコードポイント順) */
  files: ComposedFile[];
  /** そのモードの成果物フローの成果物の箱(仕様書 §5.10 の並び) */
  boxes: ArtifactFlowBox[];
  /** 成果物名(artifacts-ja)から、その成果物を作るスキルの名前を引く */
  skillOfArtifact: ReadonlyMap<string, string>;
  /** 合成に使ったベースのファイル。別のモードの合成に渡して使い回す */
  base: BaseFiles;
}

/** 合成の 1 つの失敗。source は、失敗の元になったファイル(と行番号) */
export interface ComposeFailure {
  source: string;
  message: string;
}

/** 合成の失敗。見つけた失敗をすべて持つ(仕様書 §5.7) */
export class ComposeError extends KaruraError {
  readonly failures: readonly ComposeFailure[];

  constructor(mode: string, failures: readonly ComposeFailure[]) {
    super(
      `Could not build the files to install for the ${mode} mode.`,
      failures.flatMap(({ source, message }) => [`  ${source}`, `    ${message}`]),
    );
    this.failures = failures;
  }
}

const isEqualList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((item, i) => item === b[i]);

/** スキルのフォルダ配下のパスなら、スキル名を返す */
export function skillOf(relativePath: string): string | null {
  if (!relativePath.startsWith(SKILLS_DIR)) return null;
  const [name, ...rest] = relativePath.slice(SKILLS_DIR.length).split('/');
  return name && rest.length > 0 ? name : null;
}
/** スキルの SKILL.md のパス */
export const skillFile = (skill: string) => `${SKILLS_DIR}${skill}/SKILL.md`;

const readArtifactsJa = (content: Buffer | undefined) => (content ? readFrontmatterList(content, 'artifacts-ja') : []);

function readComposedFile(packageRoot: string, relativePath: string, outputPath = relativePath): ComposedFile {
  const absolutePath = path.join(packageRoot, relativePath);
  return {
    path: outputPath,
    content: fs.readFileSync(absolutePath),
    executable: (fs.statSync(absolutePath).mode & 0o111) !== 0,
  };
}

interface Part {
  /** 部品のファイルのパス(パッケージ直下から。表示に使う) */
  source: string;
  /** 部品を当てる導入先のパス */
  target: string;
}

/**
 * ベースのファイル(package.json の files のうち cli/ と modes/ を除くすべてと、ベースのモードの成果物フロー)を、
 * 導入先のパスの辞書順で並べる。files にはパスをそのまま書く前提で、ワイルドカードは解釈しない
 */
export function listBaseFiles(packageRoot = PACKAGE_ROOT): Part[] {
  const entries = readPackageJson(packageRoot).files.filter(
    (entry) => !entry.startsWith('cli/') && entry !== MODES_DIR && !entry.startsWith(`${MODES_DIR}/`),
  );
  const files: string[] = [];
  for (const entry of entries) {
    const absolutePath = path.join(packageRoot, entry);
    if (fs.statSync(absolutePath).isDirectory()) files.push(...listFilesUnder(absolutePath).files.map((file) => `${entry}/${file}`));
    else files.push(entry);
  }
  const flowDir = `${MODES_DIR}/${loadModes(packageRoot).base}`;
  const flowParts = [...ARTIFACT_FLOW_TARGETS]
    .map(([file, target]): Part => ({ source: `${flowDir}/${file}`, target }))
    .filter(({ source }) => fs.existsSync(path.join(packageRoot, source)));
  return [...files.map((file): Part => ({ source: file, target: file })), ...flowParts].sort((a, b) => compareCodePoints(a.target, b.target));
}

/** ベースのファイルを読む */
function readBaseFiles(packageRoot = PACKAGE_ROOT): BaseFiles {
  return { files: new Map(listBaseFiles(packageRoot).map(({ source, target }) => [target, readComposedFile(packageRoot, source, target)])) };
}

// 成果物フローの箱を読む。読めなければ、その理由を返す
function readFlow(content: Buffer): FlowReading {
  try {
    return { boxes: readArtifactFlowBoxes(content.toString('utf8')) };
  } catch (error) {
    if (error instanceof ArtifactFlowError) return { error };
    throw error;
  }
}

/**
 * モードを合成する。失敗したときは、見つけた失敗をすべて持つ ComposeError を投げる。
 * base を渡すと、ベースのファイルを読み直さずに使う(同じパッケージの、別のモードの合成結果の base)
 */
export function composeMode(mode: string, packageRoot = PACKAGE_ROOT, base?: BaseFiles): Composition {
  const failures: ComposeFailure[] = [];
  const fail = (source: string, message: string) => failures.push({ source, message });
  const stopIfFailed = () => {
    if (failures.length > 0) throw new ComposeError(mode, failures);
  };

  // 1. モードの一覧を読み、モードがあることを確かめる
  let modeList: ModeList;
  try {
    modeList = loadModes(packageRoot);
  } catch (error) {
    const message = error instanceof KaruraError ? [error.message, ...error.details.map((line) => line.trim())].join(' ') : messageOf(error);
    throw new ComposeError(mode, [{ source: MODES_FILE, message }]);
  }
  const baseMode = modeList.base;
  const partsDir = `${MODES_DIR}/${mode}`;
  const partsDirExists = (id: string) => fs.statSync(path.join(packageRoot, MODES_DIR, id), { throwIfNoEntry: false })?.isDirectory();
  if (!modeList.modes.some(({ id }) => id === mode)) fail(MODES_FILE, `The ${mode} mode is not in the list`);
  if (partsDirExists(baseMode)) {
    for (const file of listFilesUnder(path.join(packageRoot, MODES_DIR, baseMode)).files) {
      if (!ARTIFACT_FLOW_TARGETS.has(file)) fail(`${MODES_DIR}/${baseMode}/${file}`, `The base mode (${baseMode}) cannot have parts other than the artifact flow`);
    }
  }
  stopIfFailed();

  // 2. ベースのファイルを読む
  const baseFiles = base ?? readBaseFiles(packageRoot);
  const files = new Map(baseFiles.files);

  // 3. 部品を読み、成果物フローは docs/ のパスに、パスの先頭の claude/ は .claude/ に読み替える。部品のフォルダが無いモードは、ベースと同じ
  const replacements = new Map<string, Part>();
  const patches = new Map<string, Part>();
  if (mode !== baseMode && partsDirExists(mode)) {
    const { files: partFiles, dirs } = listFilesUnder(path.join(packageRoot, partsDir));
    for (const dir of dirs.filter((dir) => path.posix.basename(dir) === '.claude')) {
      fail(`${partsDir}/${dir}/`, 'Parts cannot contain a folder named .claude. Use claude/ instead');
    }
    for (const file of partFiles) {
      const source = `${partsDir}/${file}`;
      if (file.split('/').includes('.claude')) continue;
      if (path.posix.basename(file) === 'CLAUDE.md') {
        fail(source, 'Parts cannot contain a file named CLAUDE.md. To change CLAUDE.md, use CLAUDE.md.patch');
        continue;
      }
      const flowFile = [...ARTIFACT_FLOW_TARGETS].find(([, flowTarget]) => flowTarget === file)?.[0];
      if (flowFile !== undefined) {
        fail(source, `The artifact flow must be at ${partsDir}/${flowFile}`);
        continue;
      }
      const target = ARTIFACT_FLOW_TARGETS.get(file) ?? (file.startsWith(PART_CLAUDE_DIR) ? `.claude/${file.slice(PART_CLAUDE_DIR.length)}` : file);
      if (target.endsWith(PATCH_EXTENSION)) patches.set(target.slice(0, -PATCH_EXTENSION.length), { source, target });
      else replacements.set(target, { source, target });
    }
  }

  // 4. そのモードの成果物フローから、使うスキルを決める(仕様書 §5.10)
  const flowPart = replacements.get(ARTIFACT_FLOW_TARGET);
  const flowSource = flowPart?.source ?? `${MODES_DIR}/${baseMode}/${ARTIFACT_FLOW_FILE}`;
  const baseFlowFile = baseFiles.files.get(ARTIFACT_FLOW_TARGET);
  let flow: FlowReading | undefined;
  if (flowPart) flow = readFlow(fs.readFileSync(path.join(packageRoot, flowPart.source)));
  else if (baseFlowFile) flow = baseFiles.flow ??= readFlow(baseFlowFile.content);
  if (flow === undefined) fail(flowSource, 'The artifact flow was not found');
  else if ('error' in flow) fail(flowSource, `Cannot read the artifact flow: ${flow.error.message}`);
  // 成果物フローを読めなければ、使うスキルを決められないので、ここで止める
  if (flow === undefined || 'error' in flow) throw new ComposeError(mode, failures);
  const { boxes } = flow;
  const boxNames = new Set(boxes.map(({ name }) => name));
  const skillsOf = (paths: Iterable<string>) => new Set([...paths].map(skillOf).filter((skill): skill is string => skill !== null));
  const baseSkills = skillsOf(baseFiles.files.keys());
  const addedSkills = new Set([...skillsOf(replacements.keys())].filter((skill) => !baseSkills.has(skill)));
  const skillSources = new Map<string, { source: string; artifactsJa: string[] }>();
  for (const skill of baseSkills) {
    skillSources.set(skill, { source: skillFile(skill), artifactsJa: readArtifactsJa(baseFiles.files.get(skillFile(skill))?.content) });
  }
  for (const skill of addedSkills) {
    const part = replacements.get(skillFile(skill));
    const content = part ? fs.readFileSync(path.join(packageRoot, part.source)) : undefined;
    skillSources.set(skill, { source: part?.source ?? `${partsDir}/claude/skills/${skill}/`, artifactsJa: readArtifactsJa(content) });
  }
  const skillOfArtifact = new Map<string, string>();
  const unusedSkills = new Set<string>();
  for (const skill of [...skillSources.keys()].sort(compareCodePoints)) {
    const { source, artifactsJa } = skillSources.get(skill)!;
    for (const name of artifactsJa) {
      const other = skillOfArtifact.get(name);
      if (other !== undefined) fail(source, `The artifact "${name}" in artifacts-ja is also in the skill ${other}`);
      else skillOfArtifact.set(name, skill);
    }
    if (artifactsJa.length === 0 || artifactsJa.some((name) => boxNames.has(name))) continue;
    unusedSkills.add(skill);
    // ベースのスキルはベースの成果物フローに、モードで足したスキルはそのモードの成果物フローに載っていなければならない
    if (mode === baseMode || addedSkills.has(skill)) {
      fail(source, `None of the artifacts in artifacts-ja (${artifactsJa.join(', ')}) are in the artifact flow ${flowSource}`);
    }
  }
  for (const file of files.keys()) {
    const skill = skillOf(file);
    if (skill !== null && unusedSkills.has(skill)) files.delete(file);
  }

  // 置き換え・パッチの対象が、そのモードで使わないスキルの中にあれば、当てずに飛ばす。
  // モードで足したスキルが成果物フローに無い失敗は 4 で示しているので、ここでは示さない
  const isInUnusedSkill = (target: string, source: string): boolean => {
    const skill = skillOf(target);
    if (skill === null || !unusedSkills.has(skill)) return false;
    if (!addedSkills.has(skill)) fail(source, `${target} is a file of the skill ${skill}, which the ${mode} mode does not use`);
    return true;
  };
  // 置き換え・パッチの結果を入れる。スキルの artifacts-ja を変えていれば失敗にする
  const addFile = (source: string, file: ComposedFile) => {
    const baseFile = baseFiles.files.get(file.path);
    const changesArtifactsJa =
      baseFile !== undefined &&
      file.path === skillFile(skillOf(file.path) ?? '') &&
      !isEqualList(readArtifactsJa(file.content), readArtifactsJa(baseFile.content));
    if (changesArtifactsJa) fail(source, `The artifacts-ja of ${file.path} cannot be changed. To use a different artifact name, add a new skill`);
    else files.set(file.path, file);
  };

  // 5. 置き換え・追加のファイルを入れる
  for (const [target, part] of [...replacements].sort(([a], [b]) => compareCodePoints(a, b))) {
    if (patches.has(target)) {
      fail(part.source, `${target} has both a replacement and a patch`);
      continue;
    }
    if (isInUnusedSkill(target, part.source)) continue;
    addFile(part.source, readComposedFile(packageRoot, part.source, target));
  }

  // 6. パッチを当てる
  for (const [target, part] of [...patches].sort(([a], [b]) => compareCodePoints(a, b))) {
    if (isInUnusedSkill(target, part.source)) continue;
    // パッチは Markdown の見出しで当てる。成果物フロー(.drawio.svg)等は、合成の途中で読む中身と食い違わないよう、置き換えで変える
    if (!target.endsWith('.md')) {
      fail(part.source, `${target} is not a Markdown file. To change it, use a replacement`);
      continue;
    }
    const baseFile = baseFiles.files.get(target);
    if (!baseFile) {
      fail(part.source, `${target} is not in the base files`);
      continue;
    }
    const patchText = fs.readFileSync(path.join(packageRoot, part.source), 'utf8');
    const patched = applyPatch(baseFile.content.toString('utf8'), patchText, target);
    for (const { line, message } of patched.failures) fail(`${part.source}:${line}`, message);
    addFile(part.source, { path: target, content: Buffer.from(patched.text), executable: baseFile.executable });
  }
  stopIfFailed();

  // 7. パスの辞書順に並べる
  return { files: [...files.values()].sort((a, b) => compareCodePoints(a.path, b.path)), boxes, skillOfArtifact, base: baseFiles };
}

/** モードを合成し、導入先に書くファイルをパスの辞書順で返す。失敗したときは ComposeError を投げる */
export function composeFiles(mode: string, packageRoot = PACKAGE_ROOT): ComposedFile[] {
  return composeMode(mode, packageRoot).files;
}
