#!/usr/bin/env node
import path from 'node:path';
import readline from 'node:readline';
import { parseArgs } from 'node:util';
import { showBanner } from '../lib/banner.ts';
import { createDecorator } from '../lib/terminal.ts';
import {
  MANIFEST_FILE,
  VERSION,
  applyPlan,
  isHomeDirectory,
  isInstalled,
  planInit,
  relativePathInside,
  toKaruraCopyPath,
  type Action,
  type ConflictStep,
  type Step,
} from '../lib/init.ts';

const EXIT_CODE = { SUCCESS: 0, FAILURE: 1, USAGE_ERROR: 2 } as const;

const HELP_TEXT = `KARURA v${VERSION}

Usage:
  karura init [dir]   Install KARURA's skills and conventions into dir (default: current directory)

Options:
  --dry-run           Show what would be done without writing anything
  --force             Overwrite existing files whose content differs
  -h, --help          Show this help
  -v, --version       Show the version
`;

const PLAN_LABELS: Record<Action, string> = {
  create: 'create',
  overwrite: 'overwrite',
  merge: 'merge',
  skip: 'unchanged',
  conflict: 'conflict',
};
// 導入後に、利用者の既存のファイルに手を入れたものだけを示す。導入記録は KARURA が管理するので示さない
const CHANGED_EXISTING_LABELS: Partial<Record<Action, string>> = {
  overwrite: 'overwritten',
  merge: 'merged',
};

const FIRST_SKILL = '/d1-business-requirement-document';

const decorate = createDecorator(process.stdout);

class UsageError extends Error {}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** 既存のファイルを残し、KARURA の版を別名で置く操作 */
type KaruraCopyStep = Step & { keptPath: string };
const isKaruraCopy = (step: Step): step is KaruraCopyStep => step.keptPath !== undefined;

const formatStep = (label: string | null, step: Step) =>
  `  ${label ? label.padEnd(13) : ''}${step.relativePath}${step.action === 'conflict' ? ` (${step.reason})` : ''}`;

function printPlan(steps: Step[], targetDir: string): void {
  for (const step of steps) console.log(formatStep(PLAN_LABELS[step.action], step));
  console.log(`\nDry run: nothing was written to ${targetDir}`);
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
  const cdPath = relativePath ?? targetDir;
  return `cd ${/\s/.test(cdPath) ? `"${cdPath}"` : cdPath}`;
}

// 2 つのパスの対応を、左側の幅をそろえて「左  ->  右」の形にする
function formatPathPairs(pairs: [left: string, right: string][]): string[] {
  const width = Math.max(...pairs.map(([left]) => left.length));
  return pairs.map(([left, right]) => `${left.padEnd(width)}  ->  ${right}`);
}

function printNextSteps(targetDir: string, karuraCopies: KaruraCopyStep[]): void {
  const cdCommand = toCdCommand(targetDir);
  const nextSteps: { title: string; lines: string[] }[] = [];
  if (karuraCopies.length > 0) {
    nextSteps.push({
      title: "Merge KARURA's versions into your files, then delete KARURA's versions:",
      lines: formatPathPairs(karuraCopies.map((step) => [step.relativePath, step.keptPath])),
    });
  }
  nextSteps.push({
    title: 'Start Claude Code in your project:',
    lines: (cdCommand ? [cdCommand, 'claude'] : ['claude']).map(decorate.command),
  });
  nextSteps.push({
    title: 'In Claude Code, create your first artifact, the business requirements document:',
    lines: [decorate.command(FIRST_SKILL)],
  });
  console.log(`\n${decorate.emoji('🚀')}${decorate.bold('Next steps')}`);
  for (const [index, { title, lines }] of nextSteps.entries()) {
    console.log(`  ${index + 1}. ${title}`);
    for (const line of lines) console.log(`       ${line}`);
  }
}

function printSummary(steps: Step[], targetDir: string): void {
  const karuraCopies = steps.filter(isKaruraCopy);
  // 導入済みのフォルダで再実行し、書き込むものがなかったときは、導入したように見せない
  if (steps.every((step) => step.action === 'skip')) {
    console.log(`${decorate.emoji('✅')}${decorate.bold('KARURA is already installed')}`);
    console.log(`   Nothing to change in ${targetDir}`);
    printNextSteps(targetDir, karuraCopies);
    return;
  }
  console.log(`${decorate.emoji('🎉')}${decorate.bold(decorate.accent('KARURA is ready!'))}`);
  console.log(`   Installed into ${targetDir}`);
  for (const step of steps) {
    const label = CHANGED_EXISTING_LABELS[step.action];
    // 別名で置いた KARURA の版は、次の手順で示す
    if (label && step.relativePath !== MANIFEST_FILE && !isKaruraCopy(step)) console.log(formatStep(label, step));
  }
  printNextSteps(targetDir, karuraCopies);
}

type ConflictResolution = 'keep' | 'overwrite' | 'cancel';
// 既存のファイルと内容が違うときの選択肢。表示の順に 1 から番号を振り、利用者は番号で選ぶ。
// 選択肢の表示・尋ねる文・答えの判定は、すべてこの一覧から作る
const CONFLICT_CHOICES: readonly { resolution: ConflictResolution; label: string }[] = [
  {
    resolution: 'keep',
    label: `Keep your files, and save KARURA's versions next to them (e.g. CLAUDE.md -> ${toKaruraCopyPath('CLAUDE.md')})`,
  },
  { resolution: 'overwrite', label: "Overwrite your files with KARURA's versions" },
  { resolution: 'cancel', label: 'Cancel (nothing will be changed)' },
];
// Enter だけのときに選ぶもの。何も変えずに済むキャンセルにする
const DEFAULT_RESOLUTION: ConflictResolution = 'cancel';
const choiceNumber = (index: number) => String(index + 1);
const DEFAULT_CHOICE_NUMBER = choiceNumber(
  CONFLICT_CHOICES.findIndex(({ resolution }) => resolution === DEFAULT_RESOLUTION),
);
// 選択肢にない答えのときに示す番号の並び(例: 1, 2, or 3)
const CHOICE_NUMBERS_TEXT = new Intl.ListFormat('en', { type: 'disjunction' }).format(
  CONFLICT_CHOICES.map((_, index) => choiceNumber(index)),
);

/**
 * 内容の違う既存のファイルをどうするかを尋ねる。
 * Enter だけ・Esc・Ctrl+C・入力の終わり(Ctrl+D)は、何も変えずに済むキャンセルとみなす。
 */
async function chooseConflictResolution(conflicts: ConflictStep[]): Promise<ConflictResolution> {
  console.log("The following files already exist and differ from KARURA's versions:\n");
  for (const step of conflicts) console.log(`  ${step.relativePath}`);
  console.log('\nHow do you want to handle them?');
  for (const [index, { label }] of CONFLICT_CHOICES.entries()) console.log(`  ${choiceNumber(index)}) ${label}`);
  console.log('');
  const prompt = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    // Esc は矢印キーなどの入力の始まりと同じ文字のため、続きが来ないと分かるまで待ってから Esc とみなす。
    // 既定の 0.5 秒では押してから抜けるまでの間が目立つため、短くする
    escapeCodeTimeout: 100,
  });
  // Ctrl+C や Esc を押されたら、入力を打ち切る
  prompt.on('SIGINT', () => prompt.close());
  const onKeypress = (_text: string | undefined, key: readline.Key | undefined) => {
    if (key?.name === 'escape') prompt.close();
  };
  // readline は、端末からの入力をキー操作に分けて process.stdin に知らせる
  process.stdin.on('keypress', onKeypress);
  prompt.setPrompt(`? Select an option [1-${CONFLICT_CHOICES.length}] (default: ${DEFAULT_CHOICE_NUMBER}): `);
  prompt.prompt();
  try {
    // 届いた行を順に読む。まとめて入力された行も取りこぼさない
    for await (const line of prompt) {
      const answer = line.trim();
      if (answer === '') return DEFAULT_RESOLUTION;
      const choice = CONFLICT_CHOICES.find((_, index) => choiceNumber(index) === answer);
      if (choice) return choice.resolution;
      console.log(`Please enter ${CHOICE_NUMBERS_TEXT}.`);
      prompt.prompt();
    }
    // 入力が打ち切られた(Esc・Ctrl+C・Ctrl+D)。改行されていないため、続くメッセージを次の行から出す
    console.log('');
    return 'cancel';
  } finally {
    process.stdin.off('keypress', onKeypress);
    prompt.close();
  }
}

async function runInit(dir: string, { force, dryRun }: { force: boolean; dryRun: boolean }): Promise<number> {
  const targetDir = path.resolve(dir);
  if (isHomeDirectory(targetDir)) {
    console.error('KARURA cannot be installed into your home directory: it would change Claude Code settings for every project.');
    console.error('Run it in your project directory, or pass one: karura init <project-dir>');
    return EXIT_CODE.FAILURE;
  }
  // 書き込む前に調べる。書き込むと導入記録ができるため
  const installedBefore = isInstalled(targetDir);
  let steps = planInit(targetDir, { force });
  let conflicts = steps.filter((step) => step.action === 'conflict');
  // 衝突が内容の違う既存のファイルだけなら、上書きするか・KARURA の版を別名で置くか・やめるかを尋ねる。
  // 尋ねられないとき(入出力が端末でない)は、衝突として止める
  const canAsk = process.stdin.isTTY && process.stdout.isTTY;
  if (!dryRun && canAsk && conflicts.length > 0 && conflicts.every((step) => step.forceable)) {
    const resolution = await chooseConflictResolution(conflicts);
    if (resolution === 'cancel') {
      console.log('Canceled. Nothing was changed.');
      return EXIT_CODE.FAILURE;
    }
    console.log('');
    steps = planInit(targetDir, resolution === 'overwrite' ? { force: true } : { keepExisting: true });
    conflicts = steps.filter((step) => step.action === 'conflict');
  }
  const hasConflicts = conflicts.length > 0;

  // ロゴは、初めて導入するときだけ表示する。
  // - 導入できないとき: 演出のあとにエラーが出ると、成功したように見えてしまう
  // - 導入済みのフォルダで再実行したとき: 毎回の演出は煩わしい
  if (!hasConflicts && !installedBefore) await showBanner(VERSION);
  if (dryRun) {
    printPlan(steps, targetDir);
    // 本番で衝突するなら、dry-run でも失敗として返す
    return hasConflicts ? EXIT_CODE.FAILURE : EXIT_CODE.SUCCESS;
  }
  if (hasConflicts) {
    printConflicts(conflicts);
    return EXIT_CODE.FAILURE;
  }
  applyPlan(steps);
  printSummary(steps, targetDir);
  return EXIT_CODE.SUCCESS;
}

function parseCommandLine(argv: string[]) {
  try {
    return parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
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

async function main(argv: string[]): Promise<number> {
  const { values: options, positionals } = parseCommandLine(argv);
  const [command, ...commandArgs] = positionals;

  if (options.version) {
    console.log(VERSION);
    return EXIT_CODE.SUCCESS;
  }
  if (options.help || command === undefined) {
    console.log(HELP_TEXT);
    return EXIT_CODE.SUCCESS;
  }
  if (command === 'init') {
    if (commandArgs.length > 1) throw new UsageError('init takes at most one directory.');
    const [dir = '.'] = commandArgs;
    return runInit(dir, { force: options.force, dryRun: options['dry-run'] });
  }
  throw new UsageError(`Unknown command: ${command}`);
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  console.error(`Error: ${messageOf(error)}`);
  if (error instanceof UsageError) {
    console.error("\nRun 'karura --help' for usage.");
    process.exitCode = EXIT_CODE.USAGE_ERROR;
  } else {
    process.exitCode = EXIT_CODE.FAILURE;
  }
}
