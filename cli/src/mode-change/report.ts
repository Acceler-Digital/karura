// モードの変更の計画を、利用者に示す形にする。差分のレポート(仕様書 §7.7)と、--dry-run --json で出す計画(§7.12)
import fs from 'node:fs';
import path from 'node:path';
import { formatMode } from '../composition/mode-list.ts';
import { VERSION } from '../composition/package-info.ts';
import { KaruraError, describeError } from '../errors.ts';
import { findUnwritableReason } from '../target-project/file-writing.ts';
import { BACKUP_DIR, REPORTS_DIR } from '../target-project/manifest.ts';
import { DISCLAIMER, conflictsOf, listPlannedOperations, type ModeChangePlan, type PlannedFile } from './plan.ts';
import { createUnifiedDiff } from './unified-diff.ts';

/** 確認の対象のファイルの、差分のレポートに書く統一差分。利用者のファイルの位置にファイルでないものがあれば空 */
export function diffOf(file: PlannedFile): string {
  const source = file.diffSource;
  if (!source || source.userContent === null) return '';
  return createUnifiedDiff(source.karuraContent, source.userContent, source.karuraLabel, source.userLabel);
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
  const cannotWrite = (reason: string) =>
    new KaruraError(`Cannot write the diff report: ${reason}`, [`  ${reportPath}`, `Make ${REPORTS_DIR}/ writable, then run again.`]);
  // ほかの書き込みと同じく、シンボリックリンクはたどらない。レポートは確認の前に書くため、たどると答える前に導入先の外へ書いてしまう
  const unwritableReason = findUnwritableReason(plan.targetDir, reportPath);
  if (unwritableReason) throw cannotWrite(unwritableReason);
  try {
    fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
    fs.writeFileSync(absolutePath, `${header}\n${conflicts.map(diffOf).join('\n')}`);
  } catch (error) {
    throw cannotWrite(describeError(error));
  }
  return reportPath;
}
