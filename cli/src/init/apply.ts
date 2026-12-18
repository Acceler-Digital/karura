// 導入(仕様書 §6)の計画を適用する。計画は plan.ts が作る
import fs from 'node:fs';
import path from 'node:path';
import { addExecutePermission } from '../target-project/file-writing.ts';
import { writesFile, type Step } from './plan.ts';

/**
 * planInit が作った計画のとおりに、導入先へファイルを書く。衝突が 1 つでも残っていれば、何も書かずに例外を投げる。
 * 書くのは create・overwrite・merge の操作だけで、steps の順に書く。途中で失敗したら、書いたものは戻さずに例外を投げる。
 * 導入記録は planInit が最後に置くので、途中で止まっても導入記録は書き換わらない
 */
export function applyInitPlan(steps: Step[]): void {
  if (steps.some((step) => step.action === 'conflict')) {
    throw new Error('Cannot write files while there are conflicts.');
  }
  for (const step of steps) {
    if (!writesFile(step)) continue;
    fs.mkdirSync(path.dirname(step.destPath), { recursive: true });
    fs.writeFileSync(step.destPath, step.content);
    if (step.executable) addExecutePermission(step.destPath);
  }
}
