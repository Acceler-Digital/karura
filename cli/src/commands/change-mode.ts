// モードを変える流れ(仕様書 §7)。計画を示し、確認し、適用して結果を示す。
// karura mode <mode-id> と、導入済みのプロジェクトで別のモードを指定した karura init --mode の両方から呼ぶ
import path from 'node:path';
import { formatMode, type ModeDefinition } from '../composition/mode-list.ts';
import { KaruraError } from '../errors.ts';
import { applyModeChange, backupDirOf, type ModeChangeAnswers, type ModeChangeResult } from '../mode-change/apply.ts';
import {
  DISCLAIMER,
  conflictsOf,
  listPlannedOperations,
  planModeChange,
  readManifestForModeChange,
  type ConflictReason,
  type FileAction,
  type ModeChangePlan,
} from '../mode-change/plan.ts';
import { chooseStamp, toPlanJson, writeReport } from '../mode-change/report.ts';
import { toKaruraCopyPath } from '../target-project/karura-copy.ts';
import { padEndToWidth } from '../terminal/decoration.ts';
import { askToType, askYesNo, canAsk, chooseByNumber, closePrompts, type Choice } from '../terminal/prompt.ts';
import { CANCELED, EXIT_CODE } from './exit-status.ts';
import {
  CANCEL_CHOICE,
  OPERATION_LABEL_WIDTH,
  SELECT_OPTION,
  decorate,
  dryRunNote,
  mergeStep,
  printJson,
  printNextStepList,
  type ConflictResolution,
  type NextStep,
} from './shared-display.ts';

// 操作の表示の並びと名前(仕様書 §7.6)
const OPERATION_LABELS: readonly [action: FileAction, label: string][] = [
  ['create', 'create'],
  ['overwrite', 'update'],
  ['restore', 'restore'],
  ['delete', 'delete'],
  ['merge', 'merge'],
  ['conflict', 'review'],
];

// 「review」のファイルに添える、確認の対象になった理由
const CONFLICT_NOTES: Record<ConflictReason, (to: ModeDefinition) => string> = {
  'user-created': () => 'you created this file',
  modified: () => 'you modified this file',
  'modified-same': () => "you modified this file; KARURA's version has not changed",
  'modified-unused': (to) => `you modified this file; not used in ${to.label}`,
};

function printModePlan(plan: ModeChangePlan, reportPath: string | null): void {
  const { from, to, artifacts } = plan;
  console.log(`Mode change: ${formatMode(from)} -> ${formatMode(to)}`);
  const operations = listPlannedOperations(plan).filter(({ action }) => action !== 'skip');
  if (operations.length > 0) {
    console.log('\nKARURA files');
    for (const [action, label] of OPERATION_LABELS) {
      for (const operation of operations.filter((candidate) => candidate.action === action)) {
        const note = operation.reason ? ` (${CONFLICT_NOTES[operation.reason](to)})` : '';
        console.log(`  ${padEndToWidth(label, OPERATION_LABEL_WIDTH)}${operation.path}${note}`);
      }
    }
  }
  const sections: [title: string, lines: string[]][] = [
    [`Artifacts not used in ${to.label}`, artifacts.unused.map(({ path: artifactPath }) => artifactPath)],
    [`Artifacts created differently in ${to.label} (consider recreating them)`, artifacts.changed.map(({ path: artifactPath }) => artifactPath)],
    [`Artifacts used in ${to.label} that do not exist yet`, artifacts.missing.map(({ path: artifactPath, skill }) => `${artifactPath}  (/${skill})`)],
  ];
  for (const [title, lines] of sections) {
    if (lines.length === 0) continue;
    console.log(`\n${title}`);
    for (const line of lines) console.log(`  ${line}`);
  }
  if (reportPath) console.log(`\nYou can review your changes in the diff report: ${reportPath}`);
}

// 修正したファイルの扱いの選択肢。確認の対象の種類に合わせて文言を変える
function conflictChoices(plan: ModeChangePlan, stamp: string): Choice<ConflictResolution>[] {
  const conflicts = conflictsOf(plan);
  const has = (reason: ConflictReason) => conflicts.some((file) => file.reason === reason);
  const choices = (keep: string, overwrite: string): Choice<ConflictResolution>[] => [
    { value: 'keep', label: keep },
    { value: 'overwrite', label: overwrite },
    CANCEL_CHOICE,
  ];
  const unused = `files not used in ${plan.to.label}`;
  const savedTo = ` (your files are backed up to ${backupDirOf(stamp)})`;
  // 新しいモードでも使うファイルを残すときの文言。残すと横に KARURA の版を置くもの(ケース 3・6)があれば、例を示す。
  // KARURA の版が変わらないもの(ケース 7)は、残すならそのまま残る
  const copied = conflicts.find((file) => file.reason === 'user-created' || file.reason === 'modified');
  let keepUsedFiles: string | null = null;
  if (copied) {
    const example = path.posix.basename(copied.path);
    const target = has('modified-same') ? "KARURA's new version next to each file that has one" : "KARURA's new versions next to them";
    keepUsedFiles = `Keep your files, and save ${target} (e.g. ${example} -> ${toKaruraCopyPath(example)})`;
  } else if (has('modified-same')) {
    keepUsedFiles = 'Keep your files as they are';
  }

  if (!has('modified-unused')) return choices(keepUsedFiles!, `Replace your files with KARURA's versions${savedTo}`);
  if (keepUsedFiles === null) return choices(`Keep your ${unused} as they are`, `Delete your ${unused}${savedTo}`);
  // 残すと、使わないファイルもそのまま残る。横に置くものが無ければ、まとめて「Keep your files as they are」と言える
  return choices(
    copied ? `${keepUsedFiles}. Keep your ${unused} as they are` : keepUsedFiles,
    `Replace your files with KARURA's versions, and delete your ${unused}${savedTo}`,
  );
}

/** 確認する(仕様書 §7.8)。どこかでキャンセルされたら null を返す */
async function askModeChange(plan: ModeChangePlan, stamp: string): Promise<ModeChangeAnswers | null> {
  const { from, to } = plan;
  const answers: ModeChangeAnswers = { moveUnusedArtifacts: false };
  if (conflictsOf(plan).length > 0) {
    console.log(`\nThe files marked "review" above differ from KARURA's versions.`);
    console.log('How do you want to handle them?');
    const choice = await chooseByNumber(conflictChoices(plan, stamp), { question: SELECT_OPTION, defaultValue: 'cancel' });
    if (choice === null || choice === 'cancel') return null;
    answers.conflicts = choice;
  }
  const unusedCount = plan.artifacts.unused.length;
  if (unusedCount > 0) {
    // 数えるのはファイル。出力パスに <…> がある成果物は、1 つで複数のファイルになるため
    console.log('');
    const fileCount = unusedCount === 1 ? '1 file' : `${unusedCount} files`;
    const move = await askYesNo(`Move the artifact files not used in ${to.label} (${fileCount}) to ${backupDirOf(stamp)}?`);
    if (move === null) return null;
    answers.moveUnusedArtifacts = move;
  }
  console.log(`\nChanging the mode from ${formatMode(from)} to ${formatMode(to)}.`);
  console.log(to.notice);
  console.log(`\n${DISCLAIMER}\n`);
  const confirmed = await askToType(to.id, `Type "${to.id}" to change the mode, or press Enter to cancel`);
  return confirmed ? answers : null;
}

function printModeChangeSummary(plan: ModeChangePlan, result: ModeChangeResult): void {
  console.log(`${decorate.emoji('✅')}${decorate.bold(`Changed the mode to ${formatMode(plan.to)}`)}`);
  if (result.backupDir) console.log(`   Backed up your files and artifacts to ${result.backupDir}`);
  const nextSteps: NextStep[] = [];
  if (result.karuraCopies.length > 0) nextSteps.push(mergeStep(result.karuraCopies.map(({ path: copyPath, originalPath }) => [copyPath, originalPath])));
  const { changed, missing } = plan.artifacts;
  if (changed.length > 0) {
    nextSteps.push({
      title: `Review the artifacts created differently in ${plan.to.label}, and recreate them if needed:`,
      lines: changed.map(({ path: artifactPath }) => artifactPath),
    });
  }
  if (missing.length > 0) {
    nextSteps.push({
      title: `Create the artifacts used in ${plan.to.label} that do not exist yet:`,
      // 出力パスが複数ある成果物は、同じスキルが複数回並ぶので 1 つにする
      lines: [...new Set(missing.map(({ skill }) => decorate.command(`/${skill}`)))],
    });
  }
  printNextStepList(nextSteps);
}

/**
 * 導入済みのプロジェクトのモードを、今のモードから toMode へ変える。
 * suggestedCommand は、端末でないときに示す、計画を見るためのコマンド
 */
export async function changeMode(
  targetDir: string,
  toMode: string,
  { dryRun, json, suggestedCommand }: { dryRun: boolean; json: boolean; suggestedCommand: string },
): Promise<number> {
  const manifest = readManifestForModeChange(targetDir);
  if (!dryRun && !canAsk()) {
    throw new KaruraError('Run the mode change in a terminal, so that you can confirm what will change.', [
      `To see what will change, run: ${suggestedCommand}`,
    ]);
  }
  const plan = planModeChange(targetDir, toMode, { manifest });
  if (dryRun) {
    if (json) {
      printJson(toPlanJson(plan));
    } else {
      printModePlan(plan, null);
      console.log(dryRunNote(targetDir));
    }
    // 確認の対象があっても成功として返す。確認は、--dry-run を付けずに実行したときに行うため
    return EXIT_CODE.SUCCESS;
  }
  // レポートのファイル名と、レポートの中の作った日時を同じ時刻にする
  const now = new Date();
  const stamp = chooseStamp(targetDir, now);
  const reportPath = writeReport(plan, stamp, now);
  printModePlan(plan, reportPath);
  const answers = await askModeChange(plan, stamp);
  // 書き込み中の Ctrl+C でプロセスが止まるよう、尋ね終えたら入力の読み取りを閉じる
  closePrompts();
  if (!answers) {
    console.log(CANCELED);
    // キャンセルしても、差分のレポートは消さずに残す(仕様書 §7.7)
    if (reportPath) console.log(`The diff report was kept: ${reportPath}`);
    return EXIT_CODE.FAILURE;
  }
  console.log('');
  printModeChangeSummary(plan, applyModeChange(plan, answers, { stamp }));
  return EXIT_CODE.SUCCESS;
}
