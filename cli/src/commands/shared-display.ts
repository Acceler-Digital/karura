// karura init と karura mode に共通の表示。モードの一覧の行・操作の名前の幅・「Next steps」・衝突の選択肢など
import { createDecorator } from '../terminal/decoration.ts';
import type { Choice } from '../terminal/prompt.ts';

// モードの一覧の、モード ID の表示の幅(半角の文字数)
const MODE_ID_WIDTH = 16;
export const formatModeRow = (id: string, label: string) => `${id.padEnd(MODE_ID_WIDTH)}${label}`;

// 操作の名前の表示の幅(半角の文字数)。一番長い名前(overwritten)のあとに、空白を 2 つ以上空ける
export const OPERATION_LABEL_WIDTH = 13;

export const decorate = createDecorator(process.stdout);

/** 案内するコマンドの引数。空白を含むなら " で囲む */
export const quoteArgument = (argument: string) => (/\s/.test(argument) ? `"${argument}"` : argument);
export const printJson = (value: unknown) => console.log(JSON.stringify(value, null, 2));

export const dryRunNote = (targetDir: string) => `\nDry run: nothing was written to ${targetDir}`;

// 2 つのパスの対応を、左側の幅をそろえて「左  ->  右」の形にする
function formatPathPairs(pairs: [left: string, right: string][]): string[] {
  const width = Math.max(...pairs.map(([left]) => left.length));
  return pairs.map(([left, right]) => `${left.padEnd(width)}  ->  ${right}`);
}

/** 「Next steps」の 1 項目 */
export interface NextStep {
  title: string;
  lines: string[];
}

export function printNextStepList(nextSteps: NextStep[]): void {
  if (nextSteps.length === 0) return;
  console.log(`\n${decorate.emoji('🚀')}${decorate.bold('Next steps')}`);
  for (const [index, { title, lines }] of nextSteps.entries()) {
    console.log(`  ${index + 1}. ${title}`);
    for (const line of lines) console.log(`       ${line}`);
  }
}

export const mergeStep = (pairs: [copyPath: string, originalPath: string][]): NextStep => ({
  title: "Merge KARURA's versions into your files, then delete KARURA's versions:",
  lines: formatPathPairs(pairs),
});

export type ConflictResolution = 'keep' | 'overwrite' | 'cancel';
// 何も変えずに済むキャンセルの選択肢。呼び出し側は、何も打たずに Enter を押したときにこれが選ばれるよう、defaultValue に 'cancel' を渡す
export const CANCEL_CHOICE: Choice<ConflictResolution> = { value: 'cancel', label: 'Cancel (nothing will be changed)' };

export const SELECT_OPTION = 'Select an option';
