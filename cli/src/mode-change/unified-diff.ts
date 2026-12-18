// 2 つのファイルの統一差分(unified diff)を作る(仕様書 §7.7)。依存パッケージを足さないため、自前で持つ

const CONTEXT_LINES = 3;
// 比べる行の組み合わせがこれより多いときは、行の対応を探さず、すべてを入れ替えとして示す(メモリを使いすぎないため)
const MAX_TABLE_SIZE = 4_000_000;
const NO_NEWLINE = '\\ No newline at end of file';

interface Line {
  text: string;
  /** ファイルの最後の行で、末尾に改行がない */
  noNewline: boolean;
}

type Change = { kind: ' ' | '-' | '+'; line: Line };

function splitLines(text: string): Line[] {
  if (text === '') return [];
  const endsWithNewline = text.endsWith('\n');
  const parts = (endsWithNewline ? text.slice(0, -1) : text).split('\n');
  return parts.map((part, index) => ({ text: part, noNewline: !endsWithNewline && index === parts.length - 1 }));
}

const sameLine = (a: Line, b: Line) => a.text === b.text && a.noNewline === b.noNewline;

// 最長共通部分列で、行の対応を決める
function diffLines(a: Line[], b: Line[]): Change[] {
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && sameLine(a[prefix]!, b[prefix]!)) prefix++;
  let suffix = 0;
  while (suffix < a.length - prefix && suffix < b.length - prefix && sameLine(a[a.length - 1 - suffix]!, b[b.length - 1 - suffix]!)) suffix++;
  const oldMiddle = a.slice(prefix, a.length - suffix);
  const newMiddle = b.slice(prefix, b.length - suffix);
  const changes: Change[] = a.slice(0, prefix).map((line) => ({ kind: ' ', line }));

  const n = oldMiddle.length;
  const m = newMiddle.length;
  if ((n + 1) * (m + 1) > MAX_TABLE_SIZE) {
    changes.push(...oldMiddle.map((line): Change => ({ kind: '-', line })), ...newMiddle.map((line): Change => ({ kind: '+', line })));
  } else {
    // lengths[indexOf(i, j)]: oldMiddle[i..] と newMiddle[j..] の最長共通部分列の長さ
    const lengths = new Uint32Array((n + 1) * (m + 1));
    const indexOf = (i: number, j: number) => i * (m + 1) + j;
    const lengthOf = (i: number, j: number) => lengths[indexOf(i, j)]!;
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        lengths[indexOf(i, j)] = sameLine(oldMiddle[i]!, newMiddle[j]!) ? lengthOf(i + 1, j + 1) + 1 : Math.max(lengthOf(i + 1, j), lengthOf(i, j + 1));
      }
    }
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && sameLine(oldMiddle[i]!, newMiddle[j]!)) {
        changes.push({ kind: ' ', line: oldMiddle[i++]! });
        j++;
      } else if (i < n && (j === m || lengthOf(i + 1, j) >= lengthOf(i, j + 1))) {
        // どちらでもよいときは、消した行を先に示す
        changes.push({ kind: '-', line: oldMiddle[i++]! });
      } else {
        changes.push({ kind: '+', line: newMiddle[j++]! });
      }
    }
  }
  changes.push(...a.slice(a.length - suffix).map((line): Change => ({ kind: ' ', line })));
  return changes;
}

// 範囲の書き方。行がないときは、その直前の行の番号を書く
const formatRange = (start: number, count: number) => `${count === 0 ? start - 1 : start},${count}`;

/**
 * old から new への統一差分を作る。違いがなければ空文字を返す。
 * どちらかが NUL 文字を含むときは、中身を比べず、違うことだけを示す
 */
export function createUnifiedDiff(oldContent: Buffer, newContent: Buffer, oldLabel: string, newLabel: string): string {
  if (oldContent.equals(newContent)) return '';
  if (oldContent.includes(0) || newContent.includes(0)) return `Binary files ${oldLabel} and ${newLabel} differ\n`;
  const changes = diffLines(splitLines(oldContent.toString('utf8')), splitLines(newContent.toString('utf8')));
  const output = [`--- ${oldLabel}`, `+++ ${newLabel}`];
  let index = 0;
  while (index < changes.length) {
    // 次の違いを探し、前後の文脈を含めて 1 つのまとまり(hunk)にする。文脈が重なるまとまりはつなげる
    const firstChange = changes.findIndex((change, position) => position >= index && change.kind !== ' ');
    if (firstChange === -1) break;
    const start = Math.max(index, firstChange - CONTEXT_LINES);
    let end = firstChange;
    for (let position = firstChange; position < changes.length; position++) {
      if (changes[position]!.kind !== ' ') end = position + 1;
      else if (position - end >= CONTEXT_LINES * 2) break;
    }
    end = Math.min(changes.length, end + CONTEXT_LINES);
    const before = changes.slice(0, start);
    const hunk = changes.slice(start, end);
    const oldStart = before.filter(({ kind }) => kind !== '+').length + 1;
    const newStart = before.filter(({ kind }) => kind !== '-').length + 1;
    const oldCount = hunk.filter(({ kind }) => kind !== '+').length;
    const newCount = hunk.filter(({ kind }) => kind !== '-').length;
    output.push(`@@ -${formatRange(oldStart, oldCount)} +${formatRange(newStart, newCount)} @@`);
    for (const { kind, line } of hunk) {
      output.push(`${kind}${line.text}`);
      if (line.noNewline) output.push(NO_NEWLINE);
    }
    index = end;
  }
  return `${output.join('\n')}\n`;
}
