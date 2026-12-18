// 導入先の .karura/ の決まり(置くファイルとフォルダ・書く中身)と、導入記録の読み取り。
// 書き込みは init/・mode-change/ が行う
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ModeList } from '../composition/mode-list.ts';
import { VERSION } from '../composition/package-info.ts';
import { KaruraError } from '../errors.ts';
import { isPlainObject, parseJsonText, toJsonBuffer } from '../json-text.ts';

export const KARURA_DIR = '.karura/';
/** 導入記録(台帳)。今のモードと、そのモードで Karura が書いたファイルのハッシュを、1 つのファイルにまとめて持つ(仕様書 §4.3) */
export const MANIFEST_FILE = `${KARURA_DIR}manifest.json`;
/** 差分のレポート(仕様書 §7.7)と退避用のフォルダ(§4.6)。.karura/ のほかのファイルと同じく、利用者にコミットしてもらう(§4.5) */
export const REPORTS_DIR = `${KARURA_DIR}reports`;
export const BACKUP_DIR = `${KARURA_DIR}backup`;

/** KARURA が管理する .karura/ のファイル。既存と内容が違っても衝突にせず書き直し、導入記録には載せない */
export const STATE_FILES: readonly string[] = [MANIFEST_FILE];
export const isStateFile = (relativePath: string) => STATE_FILES.includes(relativePath);

/** 導入記録。今のモードと、そのモードで KARURA が導入先に書いたファイルとハッシュ */
export interface Manifest {
  karuraVersion: string;
  mode: string;
  files: Record<string, string>;
}

/** ファイルの中身のハッシュ。導入記録には、Karura が書いたファイルごとに、この値を載せる */
export const sha256 = (content: Buffer) => createHash('sha256').update(content).digest('hex');

/** 導入記録の中身。files は書く順に並べておく */
export const manifestContent = (mode: string, files: Record<string, string>) => toJsonBuffer({ karuraVersion: VERSION, mode, files });

const SHA256 = /^[0-9a-f]{64}$/;

// 導入記録のパスは、Karura が書いたファイルの、導入先からの相対パス(区切りは /)。
// 導入先の外を指すパスを受け入れると、導入先の外のファイルを読んで差分のレポートに書き、上書きを選ぶと消してしまう
const isPathInsideProject = (relativePath: string) =>
  relativePath.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..' && !segment.includes('\\'));

/** 導入先に、karura init で一度でも導入したことがあるか。導入すると、最後に必ず導入記録を書く */
export function isInstalled(targetDir: string): boolean {
  return fs.existsSync(path.join(targetDir, MANIFEST_FILE));
}

// 導入記録が壊れているときのエラー(仕様書 §9.3)。モードが分からなくなるので、入れ直すときはモードを指定してもらう
const brokenManifest = (reason: string) =>
  new KaruraError(`${MANIFEST_FILE} is broken: ${reason}`, ['To reinstall in the mode you installed, run: karura init --mode <mode-id>']);

// 導入記録の位置にあるものを読めないときのエラー。理由の書き方は、init の書き込めないファイルの一覧にそろえる
const unreadableManifest = (reason: string) =>
  new KaruraError(`Cannot read ${MANIFEST_FILE}:`, [`  ${MANIFEST_FILE} (${reason})`, 'Fix or remove it, then run again.']);

// 導入記録の中身を読む。シンボリックリンクはたどらない。たどると、導入先の外のファイルを導入記録として読んでしまうため
function readManifestText(targetDir: string): string {
  for (const relativePath of [path.posix.dirname(MANIFEST_FILE), MANIFEST_FILE]) {
    if (fs.lstatSync(path.join(targetDir, relativePath), { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw unreadableManifest(`${relativePath} is a symbolic link`);
    }
  }
  const manifestPath = path.join(targetDir, MANIFEST_FILE);
  if (!fs.statSync(manifestPath).isFile()) throw unreadableManifest('not a regular file');
  return fs.readFileSync(manifestPath, 'utf8');
}

// 導入記録を JSON として読む。読めなければ KaruraError を投げる
function readManifestJson(targetDir: string): Record<string, unknown> {
  const text = readManifestText(targetDir);
  let value: unknown;
  try {
    value = parseJsonText(text);
  } catch (error) {
    if (error instanceof SyntaxError) throw brokenManifest('not valid JSON.');
    throw error;
  }
  return isPlainObject(value) ? value : {};
}

// 導入記録の mode を確かめる。無い、または modes.json の一覧に無ければ KaruraError を投げる
function checkMode(manifest: Record<string, unknown>, modeList: ModeList): string {
  const { mode } = manifest;
  if (typeof mode !== 'string') throw brokenManifest('"mode" is missing.');
  const modeIds = modeList.modes.map(({ id }) => id);
  if (!modeIds.includes(mode)) throw brokenManifest(`"mode" must be one of: ${modeIds.join(', ')}.`);
  return mode;
}

/**
 * 導入済みのプロジェクトの、今のモード。導入記録が JSON として読めないか、mode が無い・一覧に無ければ
 * KaruraError を投げる(仕様書 §9.3)。ほかのモードとみなして続けると、前回 Karura が書いた中身を取り違えるため、推測しない
 */
export function readCurrentMode(targetDir: string, modeList: ModeList): string {
  return checkMode(readManifestJson(targetDir), modeList);
}

/** 導入記録を読み、すべての項目を確かめる。壊れていれば KaruraError を投げる(仕様書 §9.3) */
export function readManifest(targetDir: string, modeList: ModeList): Manifest {
  const manifest = readManifestJson(targetDir);
  if (typeof manifest.karuraVersion !== 'string') throw brokenManifest('"karuraVersion" is missing.');
  const mode = checkMode(manifest, modeList);
  const { files } = manifest;
  const isExpectedEntry = ([filePath, hash]: [string, unknown]) => isPathInsideProject(filePath) && typeof hash === 'string' && SHA256.test(hash);
  if (!isPlainObject(files) || !Object.entries(files).every(isExpectedEntry)) {
    throw brokenManifest('"files" is not in the expected format.');
  }
  return { karuraVersion: manifest.karuraVersion, mode, files: files as Record<string, string> };
}
