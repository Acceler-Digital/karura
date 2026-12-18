// 合成とモードの変更のテストで使う、小さなパッケージ(ベースとモード別の部品)を作る道具。
// 同梱しているモードは、まだ中身がベースと同じため、モードの違いによる動きはこのパッケージで確かめる。
// テストのファイルではないため、npm test の対象(*.test.ts)には含めない
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { composeFiles } from '../src/composition/compose.ts';
import { VERSION } from '../src/composition/package-info.ts';
import { makeTempDir, writeFile } from './helpers.ts';

/** packageRoot のパッケージで mode を合成したときの、filePath の中身 */
export function composedText(packageRoot: string, mode: string, filePath: string): string {
  const file = composeFiles(mode, packageRoot).find((candidate) => candidate.path === filePath);
  assert.ok(file, `${filePath} is not in the output`);
  return file.content.toString('utf8');
}

const escapeXml = (text: string) => text.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

/** 成果物フローの箱 */
export interface FlowBox {
  label: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  style?: string;
  /** UserObject で包む */
  userObject?: boolean;
}

/**
 * draw.io 形式の成果物フローの SVG を作る。D1 のフェーズ枠(0, 0, 1000, 1000)の中に、箱を左から並べる。
 * compressed なら、draw.io と同じく圧縮して埋め込む
 */
export function makeFlowSvg(boxes: (string | FlowBox)[], { compressed = false, frames = true } = {}): string {
  const cells = ['<mxCell id="0"/>', '<mxCell id="1" parent="0"/>'];
  if (frames) {
    cells.push('<mxCell id="frame" value="D1 ビジネス要求" style="swimlane;" vertex="1" parent="1"><mxGeometry x="0" y="0" width="1000" height="1000" as="geometry"/></mxCell>');
  }
  for (const [index, entry] of boxes.entries()) {
    const box = typeof entry === 'string' ? { label: entry } : entry;
    const geometry = `<mxGeometry x="${box.x ?? 100 + index * 150}" y="${box.y ?? 100}" width="${box.width ?? 120}" height="${box.height ?? 60}" as="geometry"/>`;
    const style = escapeXml(box.style ?? 'rounded=1;whiteSpace=wrap;html=1;');
    cells.push(
      box.userObject
        ? `<UserObject id="u${index}" label="${escapeXml(box.label)}"><mxCell style="${style}" vertex="1" parent="1">${geometry}</mxCell></UserObject>`
        : `<mxCell id="b${index}" value="${escapeXml(box.label)}" style="${style}" vertex="1" parent="1">${geometry}</mxCell>`,
    );
  }
  const model = `<mxGraphModel><root>${cells.join('')}</root></mxGraphModel>`;
  const diagramBody = compressed ? zlib.deflateRawSync(Buffer.from(encodeURIComponent(model))).toString('base64') : model;
  const mxfile = `<mxfile host="test"><diagram id="d" name="page">${diagramBody}</diagram></mxfile>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" content="${escapeXml(mxfile)}"><rect width="10" height="10"/></svg>\n`;
}

/** 成果物スキルの SKILL.md を作る */
export function makeSkillMd({ artifacts, outputs, body = '' }: { artifacts?: string[]; outputs?: string[]; body?: string }): string {
  const frontmatter = ['---', 'name: skill', 'description: テスト用のスキル'];
  if (artifacts) frontmatter.push('artifacts-ja:', ...artifacts.map((name) => `  - ${name}`));
  frontmatter.push('---');
  const outputRows = (outputs ?? []).map((output) => `| \`${output}\` | 成果物 |`);
  return [...frontmatter, '', '# スキル', '', '## outputする成果物', '', '| 成果物のパス | 内容 |', '|---|---|', ...outputRows, '', body].join('\n').trimEnd() + '\n';
}

export const MODES = {
  base: 'large',
  default: 'large',
  modes: [
    { id: 'large', label: 'Large', description: 'For large projects.', notice: 'Large notice.' },
    { id: 'poc', label: 'PoC', description: 'For proofs of concept.', notice: 'PoC notice.' },
  ],
};

/**
 * 次の内容のパッケージを作り、パッケージ直下のパスを返す。extraFiles で、ファイルを足す・置き換える(null なら消す)。
 *
 * ベース(large)
 * - skill-a: 成果物 A(docs/a.md)。PoC ではパッチで変える
 * - skill-b: 成果物 B(docs/reqs/<name>.md)。PoC の成果物フローに無いので、PoC では使わない
 * - skill-c: 成果物 C(docs/reqs/common.md)。B の <name> にも当てはまるパス
 * - skill-d: 成果物 D(docs/d.md)。どのモードでも同じ
 * - tool: artifacts-ja を持たない。どのモードにも入る
 * PoC: 成果物フローは A・C・D。skill-a の SKILL.md にパッチを当て、poc-notes.md を足す
 */
export function makeFixturePackage(extraFiles: Record<string, string | null> = {}): string {
  const root = makeTempDir();
  const files: Record<string, string | null> = {
    'package.json': JSON.stringify({ name: '@test/karura', version: VERSION, files: ['module', '.claude', 'CLAUDE.md', 'docs/D0.project-management/artifact-flow.drawio.svg'] }),
    'CLAUDE.md': '# 規約\n',
    '.claude/settings.json': `${JSON.stringify({ hooks: { PostToolUse: [] } }, null, 2)}\n`,
    '.claude/skills/skill-a/SKILL.md': makeSkillMd({ artifacts: ['成果物A'], outputs: ['docs/a.md'], body: '## 手順\n\n1. 書く\n' }),
    '.claude/skills/skill-a/template.md': '# A のテンプレート\n',
    '.claude/skills/skill-b/SKILL.md': makeSkillMd({ artifacts: ['成果物B'], outputs: ['docs/reqs/<name>.md'] }),
    '.claude/skills/skill-c/SKILL.md': makeSkillMd({ artifacts: ['成果物C'], outputs: ['docs/reqs/common.md'] }),
    '.claude/skills/skill-d/SKILL.md': makeSkillMd({ artifacts: ['成果物D'], outputs: ['docs/d.md'] }),
    '.claude/skills/tool/SKILL.md': makeSkillMd({}),
    'docs/D0.project-management/artifact-flow.drawio.svg': makeFlowSvg(['成果物A', '成果物B', '成果物C', '成果物D']),
    'module/modes.json': JSON.stringify(MODES, null, 2),
    'module/poc/docs/D0.project-management/artifact-flow.drawio.svg': makeFlowSvg(['成果物A', '成果物C', '成果物D']),
    'module/poc/claude/skills/skill-a/SKILL.md.patch': '<!-- karura:append "## 手順" -->\n2. PoC では簡単に書く\n',
    'module/poc/claude/skills/skill-a/poc-notes.md': '# PoC のメモ\n',
    ...extraFiles,
  };
  for (const [relativePath, content] of Object.entries(files)) {
    if (content !== null) writeFile(root, relativePath, content);
  }
  return root;
}
