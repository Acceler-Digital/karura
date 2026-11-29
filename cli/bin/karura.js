#!/usr/bin/env node
import path from 'node:path';
import { parseArgs } from 'node:util';
import { showBanner } from '../lib/banner.js';
import { createDecorator } from '../lib/terminal.js';
import { MANIFEST_FILE, VERSION, applyPlan, isHomeDirectory, planInit } from '../lib/init.js';

const EXIT_CODE = { SUCCESS: 0, FAILURE: 1, USAGE_ERROR: 2 };

const HELP_TEXT = `KARURA v${VERSION}

Usage:
  karura init [dir]   Install KARURA's skills and conventions into dir (default: current directory)

Options:
  --dry-run           Show what would be done without writing anything
  --force             Overwrite existing files whose content differs
  -h, --help          Show this help
  -v, --version       Show the version
`;

const PLAN_LABELS = {
  create: 'create',
  overwrite: 'overwrite',
  merge: 'merge',
  skip: 'unchanged',
  conflict: 'conflict',
};
// 導入後に、利用者の既存のファイルに手を入れたものだけを示す。導入記録は KARURA が管理するので示さない
const CHANGED_EXISTING_LABELS = {
  overwrite: 'overwritten',
  merge: 'merged',
};

const FIRST_SKILL = '/d1-business-requirement-document';

const decorate = createDecorator(process.stdout);

class UsageError extends Error {}

const formatStep = (label, step) =>
  `  ${label ? label.padEnd(13) : ''}${step.relativePath}${step.reason ? ` (${step.reason})` : ''}`;

function printPlan(steps, targetDir) {
  for (const step of steps) console.log(formatStep(PLAN_LABELS[step.action], step));
  console.log(`\nDry run: nothing was written to ${targetDir}`);
}

function printConflicts(conflicts) {
  console.error('Nothing was changed because the following files cannot be written:');
  for (const step of conflicts) console.error(formatStep(null, step));
  if (conflicts.every((step) => step.forceable)) {
    console.error('\nTo overwrite them, run again with --force.');
  } else {
    console.error('\nSome of them cannot be written even with --force. Fix or remove them, then run again.');
  }
}

// 導入先へ移動するコマンド。導入先がカレントディレクトリなら null を返す。
// カレントディレクトリの中なら相対パスで、外なら絶対パスで示す
function toCdCommand(targetDir) {
  const relativePath = path.relative(process.cwd(), targetDir);
  if (relativePath === '') return null;
  const isOutsideCwd =
    relativePath === '..' || relativePath.startsWith(`..${path.sep}`) || path.isAbsolute(relativePath);
  const cdPath = isOutsideCwd ? targetDir : relativePath;
  return `cd ${/\s/.test(cdPath) ? `"${cdPath}"` : cdPath}`;
}

function printNextSteps(targetDir) {
  const cdCommand = toCdCommand(targetDir);
  const startCommands = cdCommand ? [cdCommand, 'claude'] : ['claude'];
  console.log(`\n${decorate.emoji('🚀')}${decorate.bold('Next steps')}`);
  console.log('  1. Start Claude Code in your project:');
  for (const command of startCommands) console.log(`       ${decorate.command(command)}`);
  console.log('  2. In Claude Code, create your first artifact, the business requirements document:');
  console.log(`       ${decorate.command(FIRST_SKILL)}`);
}

function printSummary(steps, targetDir) {
  // 導入済みのフォルダで再実行し、書き込むものがなかったときは、導入したように見せない
  if (steps.every((step) => step.action === 'skip')) {
    console.log(`${decorate.emoji('✅')}${decorate.bold('KARURA is already installed')}`);
    console.log(`   Nothing to change in ${targetDir}`);
    printNextSteps(targetDir);
    return;
  }
  console.log(`${decorate.emoji('🎉')}${decorate.bold(decorate.accent('KARURA is ready!'))}`);
  console.log(`   Installed into ${targetDir}`);
  for (const step of steps) {
    const label = CHANGED_EXISTING_LABELS[step.action];
    if (label && step.relativePath !== MANIFEST_FILE) console.log(formatStep(label, step));
  }
  printNextSteps(targetDir);
}

async function runInit(dir, { force, dryRun }) {
  const targetDir = path.resolve(dir);
  if (isHomeDirectory(targetDir)) {
    console.error('KARURA cannot be installed into your home directory: it would change Claude Code settings for every project.');
    console.error('Run it in your project directory, or pass one: karura init <project-dir>');
    return EXIT_CODE.FAILURE;
  }
  const steps = planInit(targetDir, { force });
  const conflicts = steps.filter((step) => step.action === 'conflict');
  const hasConflicts = conflicts.length > 0;

  // ロゴは導入できるときだけ表示する。導入できない場所で演出を見せると、成功したように見えてしまう
  if (!hasConflicts) await showBanner(VERSION);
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

function parseCommandLine(argv) {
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
    throw new UsageError(error.message);
  }
}

async function main(argv) {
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
  console.error(`Error: ${error.message}`);
  if (error instanceof UsageError) {
    console.error("\nRun 'karura --help' for usage.");
    process.exitCode = EXIT_CODE.USAGE_ERROR;
  } else {
    process.exitCode = EXIT_CODE.FAILURE;
  }
}
