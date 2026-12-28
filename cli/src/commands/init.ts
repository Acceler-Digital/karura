// karura init: KARURA を導入する(仕様書 §6)。導入済みのプロジェクトで別のモードを指定されたら、モードを変える(change-mode.ts)
import path from 'node:path';
import { composeFiles } from '../composition/compose.ts';
import { findMode, formatMode, loadModes, type ModeDefinition, type ModeList } from '../composition/mode-list.ts';
import { VERSION } from '../composition/package-info.ts';
import { KaruraError } from '../errors.ts';
import { relativePathInside } from '../file-paths.ts';
import { applyInitPlan } from '../init/apply.ts';
import { isHomeDirectory, planInit, type ConflictStep, type InitAction, type Step } from '../init/plan.ts';
import { toKaruraCopyPath } from '../target-project/karura-copy.ts';
import { isInstalled, isStateFile, readCurrentMode } from '../target-project/manifest.ts';
import { showBanner } from '../terminal/banner.ts';
import { padEndToWidth } from '../terminal/decoration.ts';
import { canAsk, chooseByNumber, closePrompts, type Choice } from '../terminal/prompt.ts';
import { CANCELED, EXIT_CODE, UsageError } from './exit-status.ts';
import {
  CANCEL_CHOICE,
  OPERATION_LABEL_WIDTH,
  SELECT_OPTION,
  decorate,
  dryRunNote,
  mergeStep,
  printNextStepList,
  quoteArgument,
  type ConflictResolution,
  type NextStep,
} from './shared-display.ts';
import { changeMode } from './change-mode.ts';

const PLAN_LABELS: Record<InitAction, string> = {
  create: 'create',
  overwrite: 'overwrite',
  merge: 'merge',
  skip: 'unchanged',
  conflict: 'conflict',
};
// 導入後に、利用者の既存のファイルに手を入れたものだけを示す。導入記録などの .karura/ のファイルは KARURA が管理するので示さない
const CHANGED_EXISTING_LABELS: Partial<Record<InitAction, string>> = {
  overwrite: 'overwritten',
  merge: 'merged',
};

const FIRST_SKILL = '/d1-business-requirement-document';

/** 既存のファイルを残し、KARURA の版を別名で置く操作 */
type KaruraCopyStep = Step & { keptPath: string };
const isKaruraCopy = (step: Step): step is KaruraCopyStep => step.keptPath !== undefined;

const formatStep = (label: string | null, step: Step) =>
  `  ${label ? padEndToWidth(label, OPERATION_LABEL_WIDTH) : ''}${step.relativePath}${step.action === 'conflict' ? ` (${step.reason})` : ''}`;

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

// 既存のファイルと内容が違うときの選択肢。表示の順に 1 から番号を振り、利用者は番号で選ぶ
const CONFLICT_CHOICES: readonly Choice<ConflictResolution>[] = [
  {
    value: 'keep',
    label: `Keep your files, and save KARURA's versions next to them (e.g. CLAUDE.md -> ${toKaruraCopyPath('CLAUDE.md')})`,
  },
  { value: 'overwrite', label: "Overwrite your files with KARURA's versions" },
  CANCEL_CHOICE,
];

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
  const choices = modeList.modes.map(({ id, label, labelJa, description }) => ({ value: id, label: `${label} (${labelJa})`, description }));
  const chosen = await chooseByNumber(choices, { question: SELECT_OPTION, defaultValue: modeList.default });
  if (chosen !== null) console.log('');
  return chosen;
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
 * karura init: dir に KARURA を導入し、終了コードを返す。
 * 使うモードは、導入済みなら導入記録のモード、未導入なら --mode のモードにする。--mode が無ければ端末で選ばせ、
 * 尋ねられないとき(端末でない・--dry-run)は既定のモードにする。
 * 導入済みのプロジェクトで別のモードを指定されたら、changeMode() でモードを変える。
 * 内容の違う既存のファイルは、--force なら上書きし、そうでなければ端末で扱いを尋ねる。尋ねられなければ、何も書かずに失敗を返す。
 * 使い方の誤りは UsageError を、導入記録が壊れているときや合成に失敗したときは KaruraError を投げる
 */
export async function runInit(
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
  let currentMode: string | null = null;
  if (installedBefore) {
    // 導入記録が壊れていて今のモードが分からなくても、--mode を付ければ、そのモードで入れ直せる(仕様書 §9.3)
    currentMode = requestedMode === undefined ? readCurrentMode(targetDir, modeList) : readModeIfReadable(targetDir, modeList);
  }
  // 導入済みのプロジェクトで今と違うモードを指定されたら、モードを変える
  if (currentMode !== null && requestedMode !== undefined && requestedMode !== currentMode) {
    // モードを変えるときは、利用者のファイルを上書きする前に必ず確認するため、--force は使えない
    if (force) throw new UsageError('--force cannot be used to change the mode. Run again without --force, and check what will change.');
    const dirArgument = dir === '.' ? '' : ` ${quoteArgument(dir)}`;
    return changeMode(targetDir, requestedMode, {
      dryRun,
      json: false,
      suggestedCommand: `karura init${dirArgument} --mode ${requestedMode} --dry-run`,
    });
  }
  const asksUser = canAsk() && !dryRun;
  // ロゴは、初めて導入するときだけ、最初に尋ねる前に表示する。尋ねることが無ければ、書き込む前に表示する。
  // - 尋ねずに失敗するときは表示しない: ロゴのあとにエラーだけが出ると、成功したように見えてしまう
  // - 導入済みのフォルダで再実行したときは表示しない: 毎回の演出は煩わしい
  let showsLogo = !installedBefore;
  const showLogoOnce = async () => {
    if (!showsLogo) return;
    showsLogo = false;
    await showBanner(VERSION);
  };

  // 使うモードを決める(仕様書 §6.4)。今のモード・--mode のモードの順に使う。
  // どちらも無ければ選ばせ、尋ねられないとき(端末でない・--dry-run)は既定のモードにする
  let mode = currentMode ?? requestedMode ?? (asksUser ? null : modeList.default);
  if (mode === null) {
    await showLogoOnce();
    mode = await chooseMode(modeList);
  }
  if (mode === null) {
    console.log(CANCELED);
    return EXIT_CODE.FAILURE;
  }

  const files = composeFiles(mode);
  let steps = planInit(targetDir, files, mode, { force });
  let conflicts = steps.filter((step) => step.action === 'conflict');
  // 衝突が内容の違う既存のファイルだけなら、上書きするか・KARURA の版を別名で置くか・やめるかを尋ねる。
  // 尋ねられないとき(入出力が端末でない)は、衝突として止める
  if (asksUser && conflicts.length > 0 && conflicts.every((step) => step.forceable)) {
    await showLogoOnce();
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

  if (!hasConflicts) await showLogoOnce();
  const modeDefinition = findMode(modeList, mode);
  if (dryRun) {
    printPlan(steps, targetDir, modeDefinition);
    // 衝突(そのままでは書き込めないファイル)があれば、--dry-run でも失敗(終了コード 1)を返す。
    // --dry-run を付けずに実行したとき、尋ねられずにそのまま導入できるかを、終了コードで確かめられるようにするため
    return hasConflicts ? EXIT_CODE.FAILURE : EXIT_CODE.SUCCESS;
  }
  if (hasConflicts) {
    printConflicts(conflicts);
    return EXIT_CODE.FAILURE;
  }
  applyInitPlan(steps);
  printSummary(steps, targetDir, modeDefinition);
  return EXIT_CODE.SUCCESS;
}
