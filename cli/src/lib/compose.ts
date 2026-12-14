// パッケージに同梱したベースとモード別の部品(module/)から、導入先に書くファイルを合成する(仕様書 §5)。
// 合成は決定論的で、同じパッケージのバージョンと同じモードからは、常にバイト単位で同じファイルができる
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ArtifactFlowError, readArtifactFlowBoxes, type ArtifactFlowBox } from './artifact-flow.ts';
import { KaruraError, messageOf } from './errors.ts';
import { isPlainObject, stripBom } from './json-text.ts';

// このファイル(cli/src/lib/compose.ts。ビルド後は cli/dist/lib/compose.js)の 3 つ上がパッケージ直下
export const PACKAGE_ROOT = fileURLToPath(new URL('../../..', import.meta.url));

interface PackageJson {
  name: string;
  version: string;
  files: string[];
}
const readPackageJson = (packageRoot: string): PackageJson =>
  JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8'));
const PACKAGE_JSON = readPackageJson(PACKAGE_ROOT);
export const PACKAGE_NAME = PACKAGE_JSON.name;
export const VERSION = PACKAGE_JSON.version;

const MODULE_DIR = 'module';
const MODES_FILE = `${MODULE_DIR}/modes.json`;
const ARTIFACT_FLOW_FILE = 'docs/D0.project-management/artifact-flow.drawio.svg';
const SKILLS_DIR = '.claude/skills/';
const PATCH_EXTENSION = '.patch';
// 部品では、導入先の .claude/ を claude/ と書く。Claude Code が部品のスキルを本物として読み込まないようにするため
const PART_CLAUDE_DIR = 'claude/';
const MODE_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** モードの定義(module/modes.json の modes[] の 1 つ) */
export interface ModeDefinition {
  id: string;
  label: string;
  description: string;
  notice: string;
}

/** モードの一覧(module/modes.json) */
export interface ModeList {
  base: string;
  default: string;
  modes: ModeDefinition[];
}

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

/** OS の区切りのパスを、区切りが / のパスにする */
export const toPosixPath = (nativePath: string) => nativePath.split(path.sep).join('/');
/** パスの辞書順の比較。UTF-8 のバイト列の順は、Unicode のコードポイントの順と同じ */
export const compareCodePoints = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b));
/** 正規表現の中で、文字どおりに当てはまるようにする */
export const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const isBlank = (line: string) => line.trim() === '';
const isEqualList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((item, i) => item === b[i]);

/** BOM を取り除き、改行を LF にそろえる */
export const toLfText = (content: Buffer | string) => stripBom(content.toString()).replace(/\r\n/g, '\n');

/** スキルのフォルダ配下のパスなら、スキル名を返す */
export function skillOf(relativePath: string): string | null {
  if (!relativePath.startsWith(SKILLS_DIR)) return null;
  const [name, ...rest] = relativePath.slice(SKILLS_DIR.length).split('/');
  return name && rest.length > 0 ? name : null;
}
/** スキルの SKILL.md のパス */
export const skillFile = (skill: string) => `${SKILLS_DIR}${skill}/SKILL.md`;

/** モードを「表示名(モード ID)」の形で示す */
export const formatMode = ({ id, label }: ModeDefinition) => `${label} (${id})`;

// ---------------------------------------------------------------- モードの一覧

const modeListCache = new Map<string, ModeList>();

// modes.json の誤りを並べる。誤りがなければ空
function findModeListProblems(value: unknown): string[] {
  if (!isPlainObject(value)) return ['The file must be a JSON object'];
  const { base, default: defaultMode, modes } = value;
  if (!Array.isArray(modes) || modes.length === 0) return ['"modes" must be a non-empty array'];
  const problems: string[] = [];
  const ids: string[] = [];
  for (const [index, mode] of modes.entries()) {
    const entry = (mode ?? {}) as Record<string, unknown>;
    for (const key of ['id', 'label', 'description', 'notice']) {
      if (typeof entry[key] !== 'string' || entry[key] === '') problems.push(`"modes[${index}].${key}" must be a non-empty string`);
    }
    if (typeof entry.id !== 'string') continue;
    if (!MODE_ID.test(entry.id)) problems.push(`"${entry.id}" cannot be used as a mode ID (use lowercase letters, digits, and hyphens)`);
    if (ids.includes(entry.id)) problems.push(`The mode ID "${entry.id}" is used more than once`);
    ids.push(entry.id);
  }
  if (typeof base !== 'string' || !ids.includes(base)) problems.push(`"base" must be one of the mode IDs (${ids.join(', ')})`);
  if (typeof defaultMode !== 'string' || !ids.includes(defaultMode)) {
    problems.push(`"default" must be one of the mode IDs (${ids.join(', ')})`);
  }
  return problems;
}

/** module/modes.json を読む。誤りがあれば KaruraError を投げる */
export function loadModes(packageRoot = PACKAGE_ROOT): ModeList {
  const cached = modeListCache.get(packageRoot);
  if (cached) return cached;
  let value: unknown;
  try {
    value = JSON.parse(fs.readFileSync(path.join(packageRoot, MODES_FILE), 'utf8'));
  } catch (error) {
    throw new KaruraError(`Cannot read ${MODES_FILE}: ${messageOf(error)}`);
  }
  const problems = findModeListProblems(value);
  if (problems.length > 0) throw new KaruraError(`${MODES_FILE} is broken.`, problems.map((problem) => `  ${problem}`));
  const modeList = value as ModeList;
  modeListCache.set(packageRoot, modeList);
  return modeList;
}

/** モード ID からモードの定義を引く */
export function findMode(modeList: ModeList, id: string): ModeDefinition {
  const mode = modeList.modes.find((candidate) => candidate.id === id);
  if (!mode) throw new Error(`Unknown mode: ${id}`);
  return mode;
}

// ---------------------------------------------------------------- frontmatter

/** 先頭の --- で囲まれた frontmatter の、閉じる --- の行番号。frontmatter がなければ null */
function findFrontmatterEnd(lines: readonly string[]): number | null {
  if (lines[0]?.trimEnd() !== '---') return null;
  const end = lines.findIndex((line, index) => index > 0 && line.trimEnd() === '---');
  return end > 0 ? end : null;
}

const unquote = (value: string) => value.trim().replace(/^(['"])(.*)\1$/, '$2');

/**
 * frontmatter から、key のリストを読む。ブロック形式(「  - 値」の行が続く)・[a, b] の形・1 つの値のいずれも読む。
 * 依存パッケージを足さないため、YAML の一部だけを扱う
 */
function readFrontmatterList(content: Buffer | string, key: string): string[] {
  const lines = toLfText(content).split('\n');
  const end = findFrontmatterEnd(lines);
  if (end === null) return [];
  const keyLine = new RegExp(`^${escapeRegExp(key)}:\\s*(.*)$`);
  for (let index = 1; index < end; index++) {
    const value = keyLine.exec(lines[index]!)?.[1]?.trim();
    if (value === undefined) continue;
    if (value.startsWith('[') && value.endsWith(']')) return value.slice(1, -1).split(',').map(unquote).filter(Boolean);
    if (value !== '') return [unquote(value)];
    const items: string[] = [];
    for (let itemIndex = index + 1; itemIndex < end; itemIndex++) {
      const item = /^\s*-\s+(.+?)\s*$/.exec(lines[itemIndex]!);
      if (!item) break;
      items.push(unquote(item[1]!));
    }
    return items;
  }
  return [];
}

const readArtifactsJa = (content: Buffer | undefined) => (content ? readFrontmatterList(content, 'artifacts-ja') : []);

// ---------------------------------------------------------------- パッチ(仕様書 §5.4・§5.5)

const PATCH_OPERATIONS = ['replace', 'remove', 'append', 'insert-before', 'insert-after', 'frontmatter'] as const;
type PatchOperationName = (typeof PATCH_OPERATIONS)[number];
const isPatchOperationName = (name: string): name is PatchOperationName => (PATCH_OPERATIONS as readonly string[]).includes(name);

interface PatchOperation {
  name: PatchOperationName;
  target: string;
  body: string[];
  /** 操作の行の行番号(1 始まり) */
  line: number;
}

interface LineFailure {
  line: number;
  message: string;
}

const OPERATION_START = /^<!--\s*karura:/;
const OPERATION_LINE = /^<!--\s*karura:(\S+)\s+"([^"]+)"\s*-->\s*$/;

function parsePatch(text: string): { operations: PatchOperation[]; failures: LineFailure[] } {
  const operations: PatchOperation[] = [];
  const failures: LineFailure[] = [];
  // 本文を集めている操作。書式の違う操作の行のあとは、次の操作の行まで読み飛ばす
  let current: PatchOperation | 'skip' | null = null;
  for (const [index, line] of text.split('\n').entries()) {
    const lineNumber = index + 1;
    if (OPERATION_START.test(line)) {
      const match = OPERATION_LINE.exec(line);
      const name = match?.[1];
      if (!match || name === undefined) {
        failures.push({ line: lineNumber, message: 'An operation line must have the form <!-- karura:<operation> "<target>" -->' });
        current = 'skip';
      } else if (!isPatchOperationName(name)) {
        failures.push({ line: lineNumber, message: `Unknown operation "${name}" (use one of: ${PATCH_OPERATIONS.join(', ')})` });
        current = 'skip';
      } else {
        current = { name, target: match[2]!, body: [], line: lineNumber };
        operations.push(current);
      }
      continue;
    }
    if (current === null) {
      if (!isBlank(line)) {
        failures.push({ line: lineNumber, message: 'There is text before the first operation line' });
        current = 'skip';
      }
    } else if (current !== 'skip') {
      current.body.push(line);
    }
  }
  // 操作が無いパッチは何も変えない。部品の書き忘れとみなす
  if (operations.length === 0 && failures.length === 0) failures.push({ line: 1, message: 'The patch has no operation lines' });
  return { operations, failures };
}

interface Heading {
  line: number;
  level: number;
  text: string;
}

const FENCE = /^ {0,3}(`{3,}|~{3,})/;

// ATX 見出しを並べる。frontmatter とコードブロックの中は見ない
function findHeadings(lines: readonly string[]): Heading[] {
  const headings: Heading[] = [];
  const start = (findFrontmatterEnd(lines) ?? -1) + 1;
  let fence: string | null = null;
  for (let index = start; index < lines.length; index++) {
    const line = lines[index]!;
    const fenceMatch = FENCE.exec(line)?.[1];
    if (fence !== null) {
      // 閉じるのは、開いたのと同じ記号で、同じ数以上が並び、ほかに何もない行
      if (fenceMatch && fenceMatch[0] === fence[0] && fenceMatch.length >= fence.length && line.trim() === fenceMatch) fence = null;
      continue;
    }
    if (fenceMatch) {
      fence = fenceMatch;
      continue;
    }
    const heading = /^(#{1,6})[ \t]+\S/.exec(line);
    if (heading) headings.push({ line: index, level: heading[1]!.length, text: line.trimEnd() });
  }
  return headings;
}

// 章の終わり(次の、同じかそれより上のレベルの見出しの行。なければファイルの終わり)
function sectionEnd(lines: readonly string[], headings: readonly Heading[], heading: Heading): number {
  return headings.find((other) => other.line > heading.line && other.level <= heading.level)?.line ?? lines.length;
}

// 「親 > 子」の形の指定から、対象の見出しを 1 つ探す。見つからない・特定できないときは理由を返す
function resolveHeading(lines: readonly string[], selector: string): Heading | string {
  const headings = findHeadings(lines);
  const [first, ...rest] = selector.split(' > ').map((part) => part.trim());
  let candidates = headings.filter((heading) => heading.text === first);
  for (const part of rest) {
    candidates = candidates.flatMap((parent) => {
      const end = sectionEnd(lines, headings, parent);
      return headings.filter((heading) => heading.line > parent.line && heading.line < end && heading.text === part);
    });
  }
  candidates = [...new Map(candidates.map((heading) => [heading.line, heading])).values()];
  if (candidates.length === 0) return 'Heading not found';
  if (candidates.length > 1) return 'More than one heading matches (specify it from a parent heading, e.g. "## A > ### B")';
  return candidates[0]!;
}

function trimBlankEnd(lines: readonly string[]): string[] {
  let end = lines.length;
  while (end > 0 && isBlank(lines[end - 1]!)) end--;
  return lines.slice(0, end);
}
// 先頭と末尾の空行を取り除く
function trimBlank(lines: readonly string[]): string[] {
  const start = lines.findIndex((line) => !isBlank(line));
  return start === -1 ? [] : trimBlankEnd(lines.slice(start));
}

// 前の章と新しい章のあいだに、空行を 1 行だけ入れる
const joinAfterBefore = (before: readonly string[]) => {
  const trimmed = trimBlankEnd(before);
  return trimmed.length > 0 ? [...trimmed, ''] : trimmed;
};
// 新しい章と次の章のあいだに、空行を 1 行だけ入れる
const joinBeforeAfter = (after: readonly string[]) => (after.length > 0 ? ['', ...after] : []);

function applyFrontmatter(lines: readonly string[], key: string, body: readonly string[]): string[] | string {
  const end = findFrontmatterEnd(lines);
  if (end === null) return 'The file has no frontmatter';
  const content = trimBlank(body);
  const keyLine = new RegExp(`^${escapeRegExp(key)}:(\\s|$)`);
  const isContinuation = (line: string) => /^[\s-]/.test(line) && !isBlank(line);
  if (content.length === 0 || !keyLine.test(content[0]!) || !content.slice(1).every(isContinuation)) {
    return `The body must have the form "${key}: <value>"`;
  }
  const start = lines.findIndex((line, index) => index > 0 && index < end && keyLine.test(line));
  if (start === -1) return [...lines.slice(0, end), ...content, ...lines.slice(end)];
  let stop = start + 1;
  while (stop < end && isContinuation(lines[stop]!)) stop++;
  return [...lines.slice(0, start), ...content, ...lines.slice(stop)];
}

// 1 つの操作を当てる。当てられないときは理由を返す
function applyOperation(lines: readonly string[], operation: PatchOperation): string[] | string {
  if (operation.name === 'frontmatter') return applyFrontmatter(lines, operation.target, operation.body);
  const heading = resolveHeading(lines, operation.target);
  if (typeof heading === 'string') return heading;
  const end = sectionEnd(lines, findHeadings(lines), heading);
  const before = lines.slice(0, heading.line);
  const section = lines.slice(heading.line, end);
  const after = lines.slice(end);
  switch (operation.name) {
    case 'replace':
      return [...joinAfterBefore(before), ...trimBlank(operation.body), ...joinBeforeAfter(after)];
    case 'remove': {
      if (operation.body.some((line) => !isBlank(line))) return 'remove cannot have a body';
      const kept = trimBlankEnd(before);
      return kept.length > 0 && after.length > 0 ? [...kept, '', ...after] : [...kept, ...after];
    }
    case 'append':
      // 本文の先頭の空行は書かれたとおりに残す。表に行を足すときは空行なしで、段落を足すときは空行 1 行で始める
      return [...before, ...trimBlankEnd(section), ...trimBlankEnd(operation.body), ...joinBeforeAfter(after)];
    case 'insert-before':
    case 'insert-after': {
      const body = trimBlank(operation.body);
      const newHeading = body[0] !== undefined ? /^#{1,6}[ \t]+\S.*$/.exec(body[0].trimEnd())?.[0] : undefined;
      if (newHeading && findHeadings(lines).some((existing) => existing.text === newHeading)) {
        return `The heading "${newHeading}" already exists`;
      }
      return operation.name === 'insert-before'
        ? [...joinAfterBefore(before), ...body, '', ...section, ...after]
        : [...before, ...trimBlankEnd(section), '', ...body, ...joinBeforeAfter(after)];
    }
  }
}

/** パッチを当てる。当てた後の内容と、当てられなかった操作の理由を返す */
function applyPatch(targetText: string, patchText: string, targetPath: string): { text: string; failures: LineFailure[] } {
  const { operations, failures } = parsePatch(toLfText(patchText));
  let lines = toLfText(targetText).split('\n');
  for (const operation of operations) {
    const result = applyOperation(lines, operation);
    if (typeof result === 'string') {
      failures.push({ line: operation.line, message: `${operation.name} "${operation.target}": ${result} (${targetPath})` });
    } else {
      lines = result;
    }
  }
  // 末尾の改行は 1 つにする
  return { text: `${trimBlankEnd(lines).join('\n')}\n`, failures };
}

// ---------------------------------------------------------------- 合成(仕様書 §5.6)

function readComposedFile(packageRoot: string, relativePath: string, outputPath = relativePath): ComposedFile {
  const absolutePath = path.join(packageRoot, relativePath);
  return {
    path: outputPath,
    content: fs.readFileSync(absolutePath),
    executable: (fs.statSync(absolutePath).mode & 0o111) !== 0,
  };
}

/** フォルダ配下のファイルとフォルダを、フォルダからの相対パス(区切りは /)で、パスの辞書順に並べる。シンボリックリンクは含めない */
export function listFilesUnder(dir: string): { files: string[]; dirs: string[] } {
  const files: string[] = [];
  const dirs: string[] = [];
  for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    const relativePath = toPosixPath(path.relative(dir, path.join(entry.parentPath, entry.name)));
    if (entry.isFile()) files.push(relativePath);
    else if (entry.isDirectory()) dirs.push(relativePath);
  }
  return { files: files.sort(compareCodePoints), dirs: dirs.sort(compareCodePoints) };
}

/**
 * ベースのファイル(package.json の files のうち、cli/ と module/ を除くすべて)を、パスの辞書順で並べる。
 * files にはパスをそのまま書く前提で、ワイルドカードは解釈しない
 */
export function listBaseFiles(packageRoot = PACKAGE_ROOT): string[] {
  const entries = readPackageJson(packageRoot).files.filter(
    (entry) => !entry.startsWith('cli/') && entry !== MODULE_DIR && !entry.startsWith(`${MODULE_DIR}/`),
  );
  const files: string[] = [];
  for (const entry of entries) {
    const absolutePath = path.join(packageRoot, entry);
    if (fs.statSync(absolutePath).isDirectory()) files.push(...listFilesUnder(absolutePath).files.map((file) => `${entry}/${file}`));
    else files.push(entry);
  }
  return files.sort(compareCodePoints);
}

interface Part {
  /** 部品のファイルのパス(パッケージ直下から。表示に使う) */
  source: string;
  /** 部品を当てる導入先のパス */
  target: string;
}

/** ベースのファイルを読む */
function readBaseFiles(packageRoot = PACKAGE_ROOT): BaseFiles {
  return { files: new Map(listBaseFiles(packageRoot).map((file) => [file, readComposedFile(packageRoot, file)])) };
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
  const partsDir = `${MODULE_DIR}/${mode}`;
  const partsDirExists = (id: string) => fs.statSync(path.join(packageRoot, MODULE_DIR, id), { throwIfNoEntry: false })?.isDirectory();
  if (!modeList.modes.some(({ id }) => id === mode)) fail(MODES_FILE, `The ${mode} mode is not in the list`);
  if (partsDirExists(baseMode)) fail(`${MODULE_DIR}/${baseMode}/`, `The base mode (${baseMode}) cannot have parts`);
  stopIfFailed();

  // 2. ベースのファイルを読む
  const baseFiles = base ?? readBaseFiles(packageRoot);
  const files = new Map(baseFiles.files);

  // 3. 部品を読み、パスの先頭の claude/ を .claude/ に読み替える。部品のフォルダが無いモードは、ベースと同じ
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
      const target = file.startsWith(PART_CLAUDE_DIR) ? `.claude/${file.slice(PART_CLAUDE_DIR.length)}` : file;
      if (target.endsWith(PATCH_EXTENSION)) patches.set(target.slice(0, -PATCH_EXTENSION.length), { source, target });
      else replacements.set(target, { source, target });
    }
  }

  // 4. そのモードの成果物フローから、使うスキルを決める(仕様書 §5.10)
  const flowPart = replacements.get(ARTIFACT_FLOW_FILE);
  const flowSource = flowPart?.source ?? ARTIFACT_FLOW_FILE;
  const baseFlowFile = baseFiles.files.get(ARTIFACT_FLOW_FILE);
  let flow: FlowReading | undefined;
  if (flowPart) flow = readFlow(fs.readFileSync(path.join(packageRoot, flowPart.source)));
  else if (baseFlowFile) flow = baseFiles.flow ??= readFlow(baseFlowFile.content);
  if (flow === undefined) fail(ARTIFACT_FLOW_FILE, 'The artifact flow was not found');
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
