// 導入(仕様書 §6)の計画を適用する。計画は plan.ts が作る
import fs from 'node:fs';
import path from 'node:path';
import { addExecutePermission } from '../target-project/file-writing.ts';
import { writesFile, type Step } from './plan.ts';

export function applyPlan(steps: Step[]): void {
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
