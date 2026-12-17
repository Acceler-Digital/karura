#!/usr/bin/env node
// karura コマンドの入口。引数を解釈して commands/ のコマンドに振り分け、失敗を利用者に示す
import { parseArgs } from 'node:util';
import { EXIT_CODE, UsageError } from '../commands/exit-status.ts';
import { runInit } from '../commands/init.ts';
import { runMode, showMode } from '../commands/mode.ts';
import { formatModeRow } from '../commands/shared-display.ts';
import { loadModes, type ModeList } from '../composition/mode-list.ts';
import { VERSION } from '../composition/package-info.ts';
import { KaruraError, messageOf } from '../errors.ts';
import { closePrompts } from '../terminal/prompt.ts';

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
