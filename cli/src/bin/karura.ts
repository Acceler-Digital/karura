#!/usr/bin/env node
import path from 'node:path';
import { parseArgs } from 'node:util';
import { showBanner } from '../lib/banner.ts';
import { VERSION, composeFiles, findMode, formatMode, loadModes, type ModeDefinition, type ModeList } from '../lib/compose.ts';
import { KaruraError, messageOf } from '../lib/errors.ts';
import { applyPlan, isHomeDirectory, planInit, relativePathInside, toKaruraCopyPath, type Action, type ConflictStep, type Step } from '../lib/init.ts';
import {
  DISCLAIMER,
  applyModeChange,
  backupDirOf,
  chooseStamp,
  conflictsOf,
  emptyPlan,
  listPlannedOperations,
  planModeChange,
  readManifestForModeChange,
  toPlanJson,
  writeReport,
  type ConflictReason,
  type FileAction,
  type ModeChangeAnswers,
  type ModeChangePlan,
  type ModeChangeResult,
} from '../lib/mode.ts';
import { isInstalled, isStateFile, readCurrentMode } from '../lib/project-state.ts';
import { askToType, askYesNo, chooseByNumber, closePrompts, type Choice } from '../lib/prompt.ts';
import { createDecorator, padEndToWidth } from '../lib/terminal.ts';

const EXIT_CODE = { SUCCESS: 0, FAILURE: 1, USAGE_ERROR: 2 } as const;
const CANCELED = 'Canceled. Nothing was changed.';

// モードの一覧の、モード ID の表示の幅(半角の文字数)
const MODE_ID_WIDTH = 16;
const formatModeRow = (id: string, label: string) => `${id.padEnd(MODE_ID_WIDTH)}${label}`;

// モードの一覧は modes.json から作る。モードを足したときに、ヘルプの文言を直さずに済むようにするため
const helpText = (modeList: ModeList) => `KARURA v${VERSION}

Usage:
  karura init [dir]       Install KARURA's skills and conventions into dir (default: current directory)
  karura mode             Show the mode of the project in the current directory
  karura mode <mode-id>   Change the mode of the project in the current directory

Options:
  --mode <mode-id>    Choose the mode to install (init only)
  --dry-run           Show what would be done without writing anything
  --json              Print the result as JSON (mode only; with a mode ID, use it with --dry-run)
  --force             Overwrite existing files whose content differs (init only)
  -h, --help          Show this help
  -v, --version       Show the version

Modes:
${modeList.modes.map(({ id, label }) => `  ${formatModeRow(id, label)}${id === modeList.default ? ' (default)' : ''}`).join('\n')}
`;

const PLAN_LABELS: Record<Action, string> = {
  create: 'create',
  overwrite: 'overwrite',
  merge: 'merge',
  skip: 'unchanged',
  conflict: 'conflict',
};
// 導入後に、利用者の既存のファイルに手を入れたものだけを示す。導入記録などの .karura/ のファイルは KARURA が管理するので示さない
const CHANGED_EXISTING_LABELS: Partial<Record<Action, string>> = {
  overwrite: 'overwritten',
  merge: 'merged',
};
// 操作の名前の表示の幅(半角の文字数)。一番長い名前(overwritten)のあとに、空白を 2 つ以上空ける
const OPERATION_LABEL_WIDTH = 13;

const FIRST_SKILL = '/d1-business-requirement-document';

const decorate = createDecorator(process.stdout);

class UsageError extends Error {}

// 利用者に尋ねられるか。入力と出力の両方が端末のときだけ尋ねる
const canAsk = () => Boolean(process.stdin.isTTY && process.stdout.isTTY);
// 案内するコマンドの引数。空白を含むなら " で囲む
const quoteArgument = (argument: string) => (/\s/.test(argument) ? `"${argument}"` : argument);
const printJson = (value: unknown) => console.log(JSON.stringify(value, null, 2));

/** 既存のファイルを残し、KARURA の版を別名で置く操作 */
type KaruraCopyStep = Step & { keptPath: string };
const isKaruraCopy = (step: Step): step is KaruraCopyStep => step.keptPath !== undefined;

const formatStep = (label: string | null, step: Step) =>
  `  ${label ? padEndToWidth(label, OPERATION_LABEL_WIDTH) : ''}${step.relativePath}${step.action === 'conflict' ? ` (${step.reason})` : ''}`;

const dryRunNote = (targetDir: string) => `\nDry run: nothing was written to ${targetDir}`;

function printPlan(steps: Step[], targetDir: string, mode: ModeDefinition): void {
  console.log(`Mode: ${formatMode(mode)}`);
  for (const step of steps) console.log(formatStep(PLAN_LABELS[step.action], step));
  console.log(dryRunNote(targetDir));
}

function printConflicts(conflicts: ConflictStep[]): void {
  console.error('Nothing was changed because the following files cannot be written:');
  for (const step of conflicts) console.error(formatStep(null, step));
  if (conflicts.every((step) => step.forceable)) {
    console.error("\nTo choose whether to keep them and save KARURA's versions next to them, run this command in a terminal.");
    console.error('To overwrite them, run again with --force.');
  } else {
    console.error('\nSome of them cannot be written even with --force. Fix or remove them, then run again.');
  }
}

// 導入先へ移動するコマンド。導入先がカレントディレクトリなら null を返す。
// カレントディレクトリの中なら相対パスで、外なら絶対パスで示す
function toCdCommand(targetDir: string): string | null {
  const relativePath = relativePathInside(process.cwd(), targetDir);
  if (relativePath === '') return null;
  return `cd ${quoteArgument(relativePath ?? targetDir)}`;
}

// 2 つのパスの対応を、左側の幅をそろえて「左  ->  右」の形にする
function formatPathPairs(pairs: [left: string, right: string][]): string[] {
  const width = Math.max(...pairs.map(([left]) => left.length));
  return pairs.map(([left, right]) => `${left.padEnd(width)}  ->  ${right}`);
}

/** 「Next steps」の 1 項目 */
interface NextStep {
  title: string;
  lines: string[];
}

function printNextStepList(nextSteps: NextStep[]): void {
  if (nextSteps.length === 0) return;
  console.log(`\n${decorate.emoji('🚀')}${decorate.bold('Next steps')}`);
  for (const [index, { title, lines }] of nextSteps.entries()) {
    console.log(`  ${index + 1}. ${title}`);
    for (const line of lines) console.log(`       ${line}`);
  }
}

const mergeStep = (pairs: [copyPath: string, originalPath: string][]): NextStep => ({
  title: "Merge KARURA's versions into your files, then delete KARURA's versions:",
  lines: formatPathPairs(pairs),
});

function printNextSteps(targetDir: string, karuraCopies: KaruraCopyStep[]): void {
  const cdCommand = toCdCommand(targetDir);
  const nextSteps: NextStep[] = [];
  if (karuraCopies.length > 0) nextSteps.push(mergeStep(karuraCopies.map((step) => [step.relativePath, step.keptPath])));
  nextSteps.push({
    title: 'Start Claude Code in your project:',
    lines: (cdCommand ? [cdCommand, 'claude'] : ['claude']).map(decorate.command),
  });
  nextSteps.push({
    title: 'In Claude Code, create your first artifact, the business requirements document:',
    lines: [decorate.command(FIRST_SKILL)],
  });
  printNextStepList(nextSteps);
}

function printSummary(steps: Step[], targetDir: string, mode: ModeDefinition): void {
  const karuraCopies = steps.filter(isKaruraCopy);
  // 導入済みのフォルダで再実行し、書き込むものがなかったときは、導入したように見せない
  if (steps.every((step) => step.action === 'skip')) {
    console.log(`${decorate.emoji('✅')}${decorate.bold('KARURA is already installed')}`);
    console.log(`   Nothing to change in ${targetDir}`);
    console.log(`   Mode: ${formatMode(mode)}`);
    printNextSteps(targetDir, karuraCopies);
    return;
  }
  console.log(`${decorate.emoji('🎉')}${decorate.bold(decorate.accent('KARURA is ready!'))}`);
  console.log(`   Installed into ${targetDir}`);
  console.log(`   Mode: ${formatMode(mode)}`);
  for (const step of steps) {
    const label = CHANGED_EXISTING_LABELS[step.action];
    // 別名で置いた KARURA の版は、次の手順で示す
    if (label && !isStateFile(step.relativePath) && !isKaruraCopy(step)) console.log(formatStep(label, step));
  }
  printNextSteps(targetDir, karuraCopies);
}

type ConflictResolution = 'keep' | 'overwrite' | 'cancel';
// 何も変えずに済むキャンセルの選択肢。Enter だけのときの既定にする
const CANCEL_CHOICE: Choice<ConflictResolution> = { value: 'cancel', label: 'Cancel (nothing will be changed)' };
// 既存のファイルと内容が違うときの選択肢。表示の順に 1 から番号を振り、利用者は番号で選ぶ
const CONFLICT_CHOICES: readonly Choice<ConflictResolution>[] = [
  {
    value: 'keep',
    label: `Keep your files, and save KARURA's versions next to them (e.g. CLAUDE.md -> ${toKaruraCopyPath('CLAUDE.md')})`,
  },
  { value: 'overwrite', label: "Overwrite your files with KARURA's versions" },
  CANCEL_CHOICE,
];
const SELECT_OPTION = 'Select an option';

/**
 * 内容の違う既存のファイルをどうするかを尋ねる。
 * Enter だけ・Esc・Ctrl+C・入力の終わり(Ctrl+D)は、何も変えずに済むキャンセルとみなす。
 */
async function chooseConflictResolution(conflicts: ConflictStep[]): Promise<ConflictResolution> {
  console.log("The following files already exist and differ from KARURA's versions:\n");
  for (const step of conflicts) console.log(`  ${step.relativePath}`);
  console.log('\nHow do you want to handle them?');
  return (await chooseByNumber(CONFLICT_CHOICES, { question: SELECT_OPTION, defaultValue: 'cancel' })) ?? 'cancel';
}

/** 導入するモードを選ばせる(仕様書 §6.4)。キャンセルなら null を返す */
async function chooseMode(modeList: ModeList): Promise<string | null> {
  console.log('Which mode do you want to use?');
  const choices = modeList.modes.map((mode) => ({ value: mode.id, label: formatMode(mode), description: mode.description }));
  return chooseByNumber(choices, { question: SELECT_OPTION, defaultValue: modeList.default });
}

function notInstalledError(targetDir: string, modeId: string): KaruraError {
  return new KaruraError(`KARURA is not installed in ${targetDir}`, [`To install it, run: karura init --mode ${modeId}`]);
}

// ---------------------------------------------------------------- モードの変更(仕様書 §7)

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
    [`Artifacts made by a different skill in ${to.label} (consider recreating them)`, artifacts.changed.map(({ path: artifactPath }) => artifactPath)],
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
      title: 'Review the artifacts now made by a different skill, and recreate them if needed:',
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
 * dryRunCommand は、端末でないときに示す、計画を見るためのコマンド
 */
async function switchMode(
  targetDir: string,
  toMode: string,
  { dryRun, json, dryRunCommand }: { dryRun: boolean; json: boolean; dryRunCommand: string },
): Promise<number> {
  const manifest = readManifestForModeChange(targetDir);
  if (!dryRun && !canAsk()) {
    throw new KaruraError('Run the mode change in a terminal, so that you can confirm what will change.', [
      `To see what will change, run: ${dryRunCommand}`,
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
    // 確認の対象があっても成功として返す。確認は本番の実行で行うため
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

// 導入記録から今のモードを読む。導入記録が壊れていて読めなければ null を返す
function readModeIfReadable(targetDir: string, modeList: ModeList): string | null {
  try {
    return readCurrentMode(targetDir, modeList);
  } catch (error) {
    if (error instanceof KaruraError) return null;
    throw error;
  }
}

/**
 * カレントディレクトリのプロジェクトと、その今のモードを読む。未導入なら、modeId で導入するコマンドを示す KaruraError を投げる
 */
function readInstalledMode(modeId: string): { targetDir: string; modeList: ModeList; current: string } {
  const targetDir = process.cwd();
  const modeList = loadModes();
  if (!isInstalled(targetDir)) throw notInstalledError(targetDir, modeId);
  return { targetDir, modeList, current: readCurrentMode(targetDir, modeList) };
}

/** karura mode: 今のモードと選べるモードを示す(仕様書 §6.5) */
function showMode({ json }: { json: boolean }): number {
  const { modeList, current } = readInstalledMode('<mode-id>');
  if (json) {
    printJson({ current, modes: modeList.modes });
    return EXIT_CODE.SUCCESS;
  }
  console.log(`Current mode: ${formatMode(findMode(modeList, current))}\n`);
  console.log('Modes:');
  for (const { id, label } of modeList.modes) console.log(`${id === current ? '*' : ' '} ${formatModeRow(id, label)}`);
  console.log('\nTo change the mode, run: karura mode <mode-id>');
  return EXIT_CODE.SUCCESS;
}

/** karura mode <モード ID>: カレントディレクトリのプロジェクトのモードを変える */
async function runMode(modeId: string, { dryRun, json }: { dryRun: boolean; json: boolean }): Promise<number> {
  const { targetDir, modeList, current } = readInstalledMode(modeId);
  if (current === modeId) {
    const mode = findMode(modeList, modeId);
    if (dryRun && json) printJson(toPlanJson(emptyPlan(targetDir, mode)));
    else console.log(`The mode is already ${formatMode(mode)}. Nothing was changed.`);
    return EXIT_CODE.SUCCESS;
  }
  return switchMode(targetDir, modeId, { dryRun, json, dryRunCommand: `karura mode ${modeId} --dry-run` });
}

// ---------------------------------------------------------------- 導入

async function runInit(
  dir: string,
  { force, dryRun, mode: requestedMode }: { force: boolean; dryRun: boolean; mode: string | undefined },
): Promise<number> {
  const targetDir = path.resolve(dir);
  if (isHomeDirectory(targetDir)) {
    console.error('KARURA cannot be installed into your home directory: it would change Claude Code settings for every project.');
    console.error('Run it in your project directory, or pass one: karura init <project-dir>');
    return EXIT_CODE.FAILURE;
  }
  const modeList = loadModes();
  // 書き込む前に調べる。書き込むと導入記録ができるため
  const installedBefore = isInstalled(targetDir);
  // 使うモードを決める(仕様書 §6.4)
  let mode: string;
  if (installedBefore) {
    // 導入記録が壊れていて今のモードが分からなくても、--mode を付ければ、そのモードで入れ直せる(仕様書 §9.3)
    const currentMode = requestedMode === undefined ? readCurrentMode(targetDir, modeList) : readModeIfReadable(targetDir, modeList);
    if (currentMode === null) {
      mode = requestedMode!;
    } else if (requestedMode !== undefined && requestedMode !== currentMode) {
      // モードを変えるときは、利用者のファイルを上書きする前に必ず確認するため、--force は使えない
      if (force) throw new UsageError('--force cannot be used to change the mode. Run again without --force, and check what will change.');
      const dirArgument = dir === '.' ? '' : ` ${quoteArgument(dir)}`;
      return switchMode(targetDir, requestedMode, {
        dryRun,
        json: false,
        dryRunCommand: `karura init${dirArgument} --mode ${requestedMode} --dry-run`,
      });
    } else {
      mode = currentMode;
    }
  } else if (requestedMode !== undefined) {
    mode = requestedMode;
  } else if (canAsk() && !dryRun) {
    const chosen = await chooseMode(modeList);
    if (chosen === null) {
      console.log(CANCELED);
      return EXIT_CODE.FAILURE;
    }
    console.log('');
    mode = chosen;
  } else {
    mode = modeList.default;
  }

  const files = composeFiles(mode);
  let steps = planInit(targetDir, files, mode, { force });
  let conflicts = steps.filter((step) => step.action === 'conflict');
  // 衝突が内容の違う既存のファイルだけなら、上書きするか・KARURA の版を別名で置くか・やめるかを尋ねる。
  // 尋ねられないとき(入出力が端末でない)は、衝突として止める
  if (!dryRun && canAsk() && conflicts.length > 0 && conflicts.every((step) => step.forceable)) {
    const resolution = await chooseConflictResolution(conflicts);
    if (resolution === 'cancel') {
      console.log(CANCELED);
      return EXIT_CODE.FAILURE;
    }
    console.log('');
    steps = planInit(targetDir, files, mode, resolution === 'overwrite' ? { force: true } : { keepExisting: true });
    conflicts = steps.filter((step) => step.action === 'conflict');
  }
  // 書き込み中の Ctrl+C でプロセスが止まるよう、尋ね終えたら入力の読み取りを閉じる
  closePrompts();
  const hasConflicts = conflicts.length > 0;

  // ロゴは、初めて導入するときだけ表示する。
  // - 導入できないとき: 演出のあとにエラーが出ると、成功したように見えてしまう
  // - 導入済みのフォルダで再実行したとき: 毎回の演出は煩わしい
  if (!hasConflicts && !installedBefore) await showBanner(VERSION);
  const modeDefinition = findMode(modeList, mode);
  if (dryRun) {
    printPlan(steps, targetDir, modeDefinition);
    // 本番で衝突するなら、dry-run でも失敗として返す
    return hasConflicts ? EXIT_CODE.FAILURE : EXIT_CODE.SUCCESS;
  }
  if (hasConflicts) {
    printConflicts(conflicts);
    return EXIT_CODE.FAILURE;
  }
  applyPlan(steps);
  printSummary(steps, targetDir, modeDefinition);
  return EXIT_CODE.SUCCESS;
}

// ---------------------------------------------------------------- コマンドライン

function parseCommandLine(argv: string[]) {
  try {
    return parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        mode: { type: 'string' },
        json: { type: 'boolean', default: false },
        force: { type: 'boolean', default: false },
        'dry-run': { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
        version: { type: 'boolean', short: 'v', default: false },
      },
    });
  } catch (error) {
    throw new UsageError(messageOf(error));
  }
}

function assertKnownMode(modeList: ModeList, modeId: string): void {
  const ids = modeList.modes.map(({ id }) => id);
  if (!ids.includes(modeId)) throw new UsageError(`Unknown mode: ${modeId}. Choose one of: ${ids.join(', ')}`);
}

async function main(argv: string[]): Promise<number> {
  const { values: options, positionals } = parseCommandLine(argv);
  const [command, ...commandArgs] = positionals;
  const dryRun = options['dry-run'];

  if (options.version) {
    console.log(VERSION);
    return EXIT_CODE.SUCCESS;
  }
  if (options.help || command === undefined) {
    console.log(helpText(loadModes()));
    return EXIT_CODE.SUCCESS;
  }
  // 使い方の誤りは、導入先を調べる前に確かめる(仕様書 §6.6)
  if (command === 'init') {
    if (commandArgs.length > 1) throw new UsageError('init takes at most one directory.');
    if (options.json) throw new UsageError('--json can only be used with mode.');
    if (options.mode !== undefined) assertKnownMode(loadModes(), options.mode);
    const [dir = '.'] = commandArgs;
    return runInit(dir, { force: options.force, dryRun, mode: options.mode });
  }
  if (command === 'mode') {
    if (commandArgs.length > 1) throw new UsageError('mode takes at most one mode ID.');
    if (options.mode !== undefined) throw new UsageError('--mode can only be used with init. To change the mode, run: karura mode <mode-id>');
    if (options.force) throw new UsageError('--force cannot be used with mode.');
    const [modeId] = commandArgs;
    if (modeId === undefined) {
      if (dryRun) throw new UsageError('--dry-run needs a mode ID: karura mode <mode-id> --dry-run');
      return showMode({ json: options.json });
    }
    if (options.json && !dryRun) throw new UsageError('--json needs --dry-run when changing the mode.');
    assertKnownMode(loadModes(), modeId);
    return runMode(modeId, { dryRun, json: options.json });
  }
  throw new UsageError(`Unknown command: ${command}`);
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  if (error instanceof UsageError) {
    console.error(`Error: ${error.message}`);
    console.error("\nRun 'karura --help' for usage.");
    process.exitCode = EXIT_CODE.USAGE_ERROR;
  } else if (error instanceof KaruraError) {
    // 何が起きたか・次に何をするか・導入先をどうしたかを示す(仕様書 §9.1)
    console.error(`Error: ${error.message}`);
    for (const line of error.details) console.error(line);
    console.error(error.changed ? 'Some files have already been changed.' : 'Nothing was changed.');
    process.exitCode = EXIT_CODE.FAILURE;
  } else {
    console.error(`Error: ${messageOf(error)}`);
    process.exitCode = EXIT_CODE.FAILURE;
  }
} finally {
  closePrompts();
}
