// karura mode: 導入済みのプロジェクトの今のモードを示す。モード ID を付けると、モードを変える(change-mode.ts)
import { findMode, formatMode, loadModes, type ModeList } from '../composition/mode-list.ts';
import { KaruraError } from '../errors.ts';
import { emptyPlan } from '../mode-change/plan.ts';
import { toPlanJson } from '../mode-change/report.ts';
import { isInstalled, readCurrentMode } from '../target-project/manifest.ts';
import { EXIT_CODE } from './exit-status.ts';
import { formatModeRow, printJson } from './shared-display.ts';
import { changeMode } from './change-mode.ts';

function notInstalledError(targetDir: string, modeId: string): KaruraError {
  return new KaruraError(`KARURA is not installed in ${targetDir}`, [`To install it, run: karura init --mode ${modeId}`]);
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
export function showMode({ json }: { json: boolean }): number {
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
export async function runMode(modeId: string, { dryRun, json }: { dryRun: boolean; json: boolean }): Promise<number> {
  const { targetDir, modeList, current } = readInstalledMode(modeId);
  if (current === modeId) {
    const mode = findMode(modeList, modeId);
    if (dryRun && json) printJson(toPlanJson(emptyPlan(targetDir, mode)));
    else console.log(`The mode is already ${formatMode(mode)}. Nothing was changed.`);
    return EXIT_CODE.SUCCESS;
  }
  return changeMode(targetDir, modeId, { dryRun, json, suggestedCommand: `karura mode ${modeId} --dry-run` });
}
