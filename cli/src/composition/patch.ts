// 部品のパッチ(*.patch)を、ベースの Markdown に当てる(仕様書 §5.4・§5.5)
import { escapeRegExp, toLfText } from '../text.ts';
import { findFrontmatterEnd } from './frontmatter.ts';

const isBlank = (line: string) => line.trim() === '';

const PATCH_OPERATIONS = ['replace', 'remove', 'append', 'insert-before', 'insert-after', 'frontmatter'] as const;
type PatchOperationName = (typeof PATCH_OPERATIONS)[number];
const isPatchOperationName = (name: string): name is PatchOperationName => (PATCH_OPERATIONS as readonly string[]).includes(name);

interface PatchOperation {
  name: PatchOperationName;
  target: string;
  body: string[];
  /** 操作の行の行番号(1 始まり) */
  line: number;
}

interface LineFailure {
  line: number;
  message: string;
}

const OPERATION_START = /^<!--\s*karura:/;
const OPERATION_LINE = /^<!--\s*karura:(\S+)\s+"([^"]+)"\s*-->\s*$/;

function parsePatch(text: string): { operations: PatchOperation[]; failures: LineFailure[] } {
  const operations: PatchOperation[] = [];
  const failures: LineFailure[] = [];
  // 本文を集めている操作。書式の違う操作の行のあとは、次の操作の行まで読み飛ばす
  let current: PatchOperation | 'skip' | null = null;
  for (const [index, line] of text.split('\n').entries()) {
    const lineNumber = index + 1;
    if (OPERATION_START.test(line)) {
      const match = OPERATION_LINE.exec(line);
      const name = match?.[1];
      if (!match || name === undefined) {
        failures.push({ line: lineNumber, message: 'An operation line must have the form <!-- karura:<operation> "<target>" -->' });
        current = 'skip';
      } else if (!isPatchOperationName(name)) {
        failures.push({ line: lineNumber, message: `Unknown operation "${name}" (use one of: ${PATCH_OPERATIONS.join(', ')})` });
        current = 'skip';
      } else {
        current = { name, target: match[2]!, body: [], line: lineNumber };
        operations.push(current);
      }
      continue;
    }
    if (current === null) {
      if (!isBlank(line)) {
        failures.push({ line: lineNumber, message: 'There is text before the first operation line' });
        current = 'skip';
      }
    } else if (current !== 'skip') {
      current.body.push(line);
    }
  }
  // 操作が無いパッチは何も変えない。部品の書き忘れとみなす
  if (operations.length === 0 && failures.length === 0) failures.push({ line: 1, message: 'The patch has no operation lines' });
  return { operations, failures };
}

interface Heading {
  line: number;
  level: number;
  text: string;
}

const FENCE = /^ {0,3}(`{3,}|~{3,})/;

// ATX 見出しを並べる。frontmatter とコードブロックの中は見ない
function findHeadings(lines: readonly string[]): Heading[] {
  const headings: Heading[] = [];
  const start = (findFrontmatterEnd(lines) ?? -1) + 1;
  let fence: string | null = null;
  for (let index = start; index < lines.length; index++) {
    const line = lines[index]!;
    const fenceMatch = FENCE.exec(line)?.[1];
    if (fence !== null) {
      // 閉じるのは、開いたのと同じ記号で、同じ数以上が並び、ほかに何もない行
      if (fenceMatch && fenceMatch[0] === fence[0] && fenceMatch.length >= fence.length && line.trim() === fenceMatch) fence = null;
      continue;
    }
    if (fenceMatch) {
      fence = fenceMatch;
      continue;
    }
    const heading = /^(#{1,6})[ \t]+\S/.exec(line);
    if (heading) headings.push({ line: index, level: heading[1]!.length, text: line.trimEnd() });
  }
  return headings;
}

// 章の終わり(次の、同じかそれより上のレベルの見出しの行。なければファイルの終わり)
function sectionEnd(lines: readonly string[], headings: readonly Heading[], heading: Heading): number {
  return headings.find((other) => other.line > heading.line && other.level <= heading.level)?.line ?? lines.length;
}

// 「親 > 子」の形の指定から、対象の見出しを 1 つ探す。見つからない・特定できないときは理由を返す
function resolveHeading(lines: readonly string[], selector: string): Heading | string {
  const headings = findHeadings(lines);
  const [first, ...rest] = selector.split(' > ').map((part) => part.trim());
  let candidates = headings.filter((heading) => heading.text === first);
  for (const part of rest) {
    candidates = candidates.flatMap((parent) => {
      const end = sectionEnd(lines, headings, parent);
      return headings.filter((heading) => heading.line > parent.line && heading.line < end && heading.text === part);
    });
  }
  candidates = [...new Map(candidates.map((heading) => [heading.line, heading])).values()];
  if (candidates.length === 0) return 'Heading not found';
  if (candidates.length > 1) return 'More than one heading matches (specify it from a parent heading, e.g. "## A > ### B")';
  return candidates[0]!;
}

function trimBlankEnd(lines: readonly string[]): string[] {
  let end = lines.length;
  while (end > 0 && isBlank(lines[end - 1]!)) end--;
  return lines.slice(0, end);
}
// 先頭と末尾の空行を取り除く
function trimBlank(lines: readonly string[]): string[] {
  const start = lines.findIndex((line) => !isBlank(line));
  return start === -1 ? [] : trimBlankEnd(lines.slice(start));
}

// 前の章と新しい章のあいだに、空行を 1 行だけ入れる
const joinAfterBefore = (before: readonly string[]) => {
  const trimmed = trimBlankEnd(before);
  return trimmed.length > 0 ? [...trimmed, ''] : trimmed;
};
// 新しい章と次の章のあいだに、空行を 1 行だけ入れる
const joinBeforeAfter = (after: readonly string[]) => (after.length > 0 ? ['', ...after] : []);

function applyFrontmatter(lines: readonly string[], key: string, body: readonly string[]): string[] | string {
  const end = findFrontmatterEnd(lines);
  if (end === null) return 'The file has no frontmatter';
  const content = trimBlank(body);
  const keyLine = new RegExp(`^${escapeRegExp(key)}:(\\s|$)`);
  const isContinuation = (line: string) => /^[\s-]/.test(line) && !isBlank(line);
  if (content.length === 0 || !keyLine.test(content[0]!) || !content.slice(1).every(isContinuation)) {
    return `The body must have the form "${key}: <value>"`;
  }
  const start = lines.findIndex((line, index) => index > 0 && index < end && keyLine.test(line));
  if (start === -1) return [...lines.slice(0, end), ...content, ...lines.slice(end)];
  let stop = start + 1;
  while (stop < end && isContinuation(lines[stop]!)) stop++;
  return [...lines.slice(0, start), ...content, ...lines.slice(stop)];
}

// 1 つの操作を当てる。当てられないときは理由を返す
function applyOperation(lines: readonly string[], operation: PatchOperation): string[] | string {
  if (operation.name === 'frontmatter') return applyFrontmatter(lines, operation.target, operation.body);
  const heading = resolveHeading(lines, operation.target);
  if (typeof heading === 'string') return heading;
  const end = sectionEnd(lines, findHeadings(lines), heading);
  const before = lines.slice(0, heading.line);
  const section = lines.slice(heading.line, end);
  const after = lines.slice(end);
  switch (operation.name) {
    case 'replace':
      return [...joinAfterBefore(before), ...trimBlank(operation.body), ...joinBeforeAfter(after)];
    case 'remove': {
      if (operation.body.some((line) => !isBlank(line))) return 'remove cannot have a body';
      const kept = trimBlankEnd(before);
      return kept.length > 0 && after.length > 0 ? [...kept, '', ...after] : [...kept, ...after];
    }
    case 'append':
      // 本文の先頭の空行は書かれたとおりに残す。表に行を足すときは空行なしで、段落を足すときは空行 1 行で始める
      return [...before, ...trimBlankEnd(section), ...trimBlankEnd(operation.body), ...joinBeforeAfter(after)];
    case 'insert-before':
    case 'insert-after': {
      const body = trimBlank(operation.body);
      const newHeading = body[0] !== undefined ? /^#{1,6}[ \t]+\S.*$/.exec(body[0].trimEnd())?.[0] : undefined;
      if (newHeading && findHeadings(lines).some((existing) => existing.text === newHeading)) {
        return `The heading "${newHeading}" already exists`;
      }
      return operation.name === 'insert-before'
        ? [...joinAfterBefore(before), ...body, '', ...section, ...after]
        : [...before, ...trimBlankEnd(section), '', ...body, ...joinBeforeAfter(after)];
    }
  }
}

/** パッチを当てる。当てた後の内容と、当てられなかった操作の理由を返す */
export function applyPatch(targetText: string, patchText: string, targetPath: string): { text: string; failures: LineFailure[] } {
  const { operations, failures } = parsePatch(toLfText(patchText));
  let lines = toLfText(targetText).split('\n');
  for (const operation of operations) {
    const result = applyOperation(lines, operation);
    if (typeof result === 'string') {
      failures.push({ line: operation.line, message: `${operation.name} "${operation.target}": ${result} (${targetPath})` });
    } else {
      lines = result;
    }
  }
  // 末尾の改行は 1 つにする
  return { text: `${trimBlankEnd(lines).join('\n')}\n`, failures };
}
