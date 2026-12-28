// パッケージの modes/modes.json(モードの一覧)を読む(仕様書 §5.2)
import fs from 'node:fs';
import path from 'node:path';
import { KaruraError, messageOf } from '../errors.ts';
import { isPlainObject } from '../text.ts';
import { PACKAGE_ROOT } from './package-info.ts';

/** モードごとの成果物フローと部品(modes/<モード ID>/)と、モードの一覧を置くフォルダ */
export const MODES_DIR = 'modes';
export const MODES_FILE = `${MODES_DIR}/modes.json`;
const MODE_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** モードの定義(modes/modes.json の modes[] の 1 つ) */
export interface ModeDefinition {
  id: string;
  label: string;
  /** 日本語の表示名。CLI の表示は英語だが、モードを選ばせるときは、どのモードかが日本語でも分かるように添える */
  labelJa: string;
  description: string;
  notice: string;
}

/** モードの一覧(modes/modes.json) */
export interface ModeList {
  base: string;
  default: string;
  modes: ModeDefinition[];
}

/** モードを「表示名(モード ID)」の形で示す */
export const formatMode = ({ id, label }: ModeDefinition) => `${label} (${id})`;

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
    for (const key of ['id', 'label', 'labelJa', 'description', 'notice']) {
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

/** modes/modes.json を読む。誤りがあれば KaruraError を投げる */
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
