// 合成(cli/src/composition/)のテスト。モードの違いは、小さなパッケージ(fixture-package.ts)で確かめる
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { ComposeError, composeFiles, composeMode, listBaseFiles } from '../../src/composition/compose.ts';
import { loadModes } from '../../src/composition/mode-list.ts';
import { PACKAGE_ROOT } from '../../src/composition/package-info.ts';
import { composedText, makeFixturePackage, makeFlowSvg, makeSkillMd } from '../fixture-package.ts';

const pathsOf = (root: string, mode: string) => composeFiles(mode, root).map((file) => file.path);
const textOf = composedText;

/** 合成に失敗し、すべての失敗を返すことを確かめる */
function composeFailures(root: string, mode = 'poc') {
  try {
    composeMode(mode, root);
  } catch (error) {
    assert.ok(error instanceof ComposeError, String(error));
    // karura-mode スキルが、KARURA のパッケージの不備と見分けるのに使う文言(SKILL.md)
    assert.equal(error.message, `Could not build the files to install for the ${mode} mode.`);
    return error.failures.map(({ source, message }) => `${source}: ${message}`);
  }
  assert.fail('composing should fail');
}

const BASE_CLAUDE_MD = [
  '# 規約',
  '',
  '## 1. 書式',
  '',
  '本文1',
  '',
  '## 2. 表',
  '',
  '| a | b |',
  '|---|---|',
  '| 1 | 2 |',
  '',
  '## 3. 手順',
  '',
  '### 手順',
  '',
  '手順3',
  '',
  '## 4. 例',
  '',
  '```markdown',
  '## コードの中の見出し',
  '```',
  '',
  '### 手順',
  '',
  '手順4',
  '',
].join('\n');

// ベースの CLAUDE.md に patch を当てた結果
const patchClaudeMd = (patch: string, base = BASE_CLAUDE_MD) =>
  textOf(makeFixturePackage({ 'CLAUDE.md': base, 'modes/poc/CLAUDE.md.patch': patch }), 'poc', 'CLAUDE.md');
const patchFailures = (patch: string) => composeFailures(makeFixturePackage({ 'CLAUDE.md': BASE_CLAUDE_MD, 'modes/poc/CLAUDE.md.patch': patch }));

describe('同梱しているモード', () => {
  test('ベースのモードの出力は、パッケージのファイルとバイト単位で同じ', () => {
    const files = composeFiles(loadModes().base);
    assert.deepEqual(
      files.map((file) => file.path),
      listBaseFiles().map(({ target }) => target),
    );
    for (const [index, { source, target }] of listBaseFiles().entries()) {
      assert.ok(files[index]!.content.equals(fs.readFileSync(path.join(PACKAGE_ROOT, source))), target);
    }
  });

  test('すべてのモードを合成でき、2 回合成しても同じ結果になる', () => {
    for (const { id } of loadModes().modes) {
      const first = composeFiles(id);
      const second = composeFiles(id);
      assert.deepEqual(
        first.map((file) => [file.path, file.content.toString('base64'), file.executable]),
        second.map((file) => [file.path, file.content.toString('base64'), file.executable]),
        id,
      );
    }
  });

  test('modes/ は導入先に書かない', () => {
    assert.ok(composeFiles(loadModes().default).every((file) => !file.path.startsWith('modes/') && !file.path.startsWith('cli/')));
  });
});

describe('成果物フローの置き場所', () => {
  const FLOW_IN_PROJECT = 'docs/D0.project-management/artifact-flow.drawio.svg';

  test('どのモードも、modes/<モード ID>/ の成果物フローを、導入先の docs/ に書く', () => {
    const root = makeFixturePackage({ 'modes/large/artifact-flow.md': '# 大規模\n', 'modes/poc/artifact-flow.md': '# PoC\n' });
    for (const mode of ['large', 'poc']) {
      assert.equal(textOf(root, mode, FLOW_IN_PROJECT), fs.readFileSync(path.join(root, 'modes', mode, 'artifact-flow.drawio.svg'), 'utf8'));
      assert.ok(!pathsOf(root, mode).includes('artifact-flow.drawio.svg'), '導入先の直下には書かない');
    }
    assert.equal(textOf(root, 'large', 'docs/D0.project-management/artifact-flow.md'), '# 大規模\n');
    assert.equal(textOf(root, 'poc', 'docs/D0.project-management/artifact-flow.md'), '# PoC\n');
  });

  test('modes/<モード ID>/docs/ に置くと、置き場所を示して失敗する', () => {
    assert.deepEqual(composeFailures(makeFixturePackage({ [`modes/poc/${FLOW_IN_PROJECT}`]: makeFlowSvg(['成果物A']) })), [
      `modes/poc/${FLOW_IN_PROJECT}: The artifact flow must be at modes/poc/artifact-flow.drawio.svg`,
    ]);
  });

  test('macOS の Finder が作る .DS_Store は、導入先に書かず、失敗にもしない', () => {
    const root = makeFixturePackage({ 'modes/large/.DS_Store': 'x', 'modes/poc/.DS_Store': 'x', '.claude/skills/.DS_Store': 'x' });
    for (const mode of ['large', 'poc']) assert.ok(!pathsOf(root, mode).some((file) => file.endsWith('.DS_Store')), mode);
  });

  test('ベースのモードの成果物フローが無ければ失敗する', () => {
    assert.deepEqual(composeFailures(makeFixturePackage({ 'modes/large/artifact-flow.drawio.svg': null }), 'large'), [
      'modes/large/artifact-flow.drawio.svg: The artifact flow was not found',
    ]);
  });
});

describe('使うスキルの決め方', () => {
  test('成果物フローに箱が無いスキルは入れず、artifacts-ja を持たないスキルは入れる', () => {
    const root = makeFixturePackage();
    const poc = pathsOf(root, 'poc');
    assert.ok(!poc.some((file) => file.startsWith('.claude/skills/skill-b/')));
    assert.ok(poc.includes('.claude/skills/tool/SKILL.md'));
    assert.ok(poc.includes('.claude/skills/skill-a/poc-notes.md'), 'claude/ は .claude/ に読み替える');
    assert.ok(pathsOf(root, 'large').includes('.claude/skills/skill-b/SKILL.md'));
  });

  test('モードで足したスキルは、そのモードの成果物フローに箱があれば入る', () => {
    const root = makeFixturePackage({
      'modes/poc/artifact-flow.drawio.svg': makeFlowSvg(['成果物A', '成果物E']),
      'modes/poc/claude/skills/skill-e/SKILL.md': makeSkillMd({ artifacts: ['成果物E'], outputs: ['docs/e.md'] }),
    });
    assert.ok(pathsOf(root, 'poc').includes('.claude/skills/skill-e/SKILL.md'));
  });

  test('ファイルはパスの辞書順に並べる', () => {
    const paths = pathsOf(makeFixturePackage(), 'poc');
    assert.deepEqual(paths, [...paths].sort());
  });
});

describe('パッチ', () => {
  test('replace は章を丸ごと置き換え、前後の章との間に空行を 1 行入れる', () => {
    const patched = patchClaudeMd('<!-- karura:replace "## 1. 書式" -->\n\n## 1. 書式(PoC)\n\nPoC の本文\n\n\n');
    assert.ok(patched.startsWith('# 規約\n\n## 1. 書式(PoC)\n\nPoC の本文\n\n## 2. 表\n'), patched);
  });

  test('remove は章を丸ごと削る', () => {
    assert.ok(patchClaudeMd('<!-- karura:remove "## 2. 表" -->\n').includes('本文1\n\n## 3. 手順\n'));
  });

  test('append は章の最後に足す。表の行は空行なしで、段落は空行 1 行で始める', () => {
    assert.ok(patchClaudeMd('<!-- karura:append "## 2. 表" -->\n| 3 | 4 |\n').includes('| 1 | 2 |\n| 3 | 4 |\n\n## 3. 手順\n'));
    assert.ok(patchClaudeMd('<!-- karura:append "## 2. 表" -->\n\n追記\n').includes('| 1 | 2 |\n\n追記\n\n## 3. 手順\n'));
  });

  test('insert-before・insert-after は、章の直前・直後(子の章を含む)に新しい章を入れる', () => {
    assert.ok(patchClaudeMd('<!-- karura:insert-before "## 3. 手順" -->\n## 2.5 追加\n\n本文\n').includes('| 1 | 2 |\n\n## 2.5 追加\n\n本文\n\n## 3. 手順\n'));
    assert.ok(patchClaudeMd('<!-- karura:insert-after "## 3. 手順" -->\n## 3.5 追加\n\n本文\n').includes('手順3\n\n## 3.5 追加\n\n本文\n\n## 4. 例\n'));
  });

  test('同じ見出しが複数あるときは、親の見出しから > でつないで指定する', () => {
    const patched = patchClaudeMd('<!-- karura:replace "## 4. 例 > ### 手順" -->\n### 手順\n\n新しい手順4\n');
    assert.ok(patched.includes('### 手順\n\n手順3\n'));
    assert.ok(patched.endsWith('### 手順\n\n新しい手順4\n'));
  });

  test('操作は書かれた順に、前の操作の結果に当てる', () => {
    const patched = patchClaudeMd('<!-- karura:remove "## 1. 書式" -->\n<!-- karura:remove "## 2. 表" -->\n');
    assert.ok(patched.startsWith('# 規約\n\n## 3. 手順\n'), patched);
  });

  test('frontmatter はキーを置き換え、無ければ末尾に足す', () => {
    const root = makeFixturePackage({
      'modes/poc/claude/skills/skill-a/SKILL.md.patch':
        '<!-- karura:frontmatter "description" -->\ndescription: \'PoC 用のスキル\'\n<!-- karura:frontmatter "argument-hint" -->\nargument-hint: "[名前]"\n',
    });
    const skillMd = textOf(root, 'poc', '.claude/skills/skill-a/SKILL.md');
    assert.ok(skillMd.startsWith("---\nname: skill\ndescription: 'PoC 用のスキル'\nartifacts-ja:\n  - 成果物A\nargument-hint: \"[名前]\"\n---\n"), skillMd);
  });

  test('当てたファイルは、BOM を取り除き、改行を LF にし、末尾の改行を 1 つにする', () => {
    const base = `﻿${BASE_CLAUDE_MD.replaceAll('\n', '\r\n')}\r\n\r\n`;
    const patched = patchClaudeMd('<!-- karura:append "## 4. 例" -->\n追記\n', base);
    assert.ok(!patched.includes('\r') && !patched.startsWith('﻿'));
    assert.ok(patched.endsWith('手順4\n追記\n'), JSON.stringify(patched.slice(-20)));
  });
});

describe('合成の失敗', () => {
  test('パッチの失敗は、部品・行番号・操作・理由を示し、すべてを並べる', () => {
    const failures = patchFailures(
      [
        '<!-- karura:replace "## ない見出し" -->',
        '## X',
        '<!-- karura:replace "### 手順" -->',
        '### 手順',
        '<!-- karura:replace "## コードの中の見出し" -->',
        '## Y',
        '<!-- karura:rename "## 1. 書式" -->',
        '<!-- karura:replace ## 1. 書式 -->',
        '<!-- karura:remove "## 2. 表" -->',
        '本文',
        '<!-- karura:insert-after "## 3. 手順" -->',
        '## 1. 書式',
        '<!-- karura:frontmatter "name" -->',
        'name: x',
      ].join('\n'),
    );
    const source = 'modes/poc/CLAUDE.md.patch';
    assert.deepEqual(failures, [
      `${source}:7: Unknown operation "rename" (use one of: replace, remove, append, insert-before, insert-after, frontmatter)`,
      `${source}:8: An operation line must have the form <!-- karura:<operation> "<target>" -->`,
      `${source}:1: replace "## ない見出し": Heading not found (CLAUDE.md)`,
      `${source}:3: replace "### 手順": More than one heading matches (specify it from a parent heading, e.g. "## A > ### B") (CLAUDE.md)`,
      `${source}:5: replace "## コードの中の見出し": Heading not found (CLAUDE.md)`,
      `${source}:9: remove "## 2. 表": remove cannot have a body (CLAUDE.md)`,
      `${source}:11: insert-after "## 3. 手順": The heading "## 1. 書式" already exists (CLAUDE.md)`,
      `${source}:13: frontmatter "name": The file has no frontmatter (CLAUDE.md)`,
    ]);
  });

  test('frontmatter の本文のキーが対象と違うと失敗する', () => {
    const root = makeFixturePackage({ 'modes/poc/claude/skills/skill-a/SKILL.md.patch': '<!-- karura:frontmatter "description" -->\nname: x\n' });
    assert.match(composeFailures(root).join('\n'), /frontmatter "description": The body must have the form "description: <value>"/);
  });

  test('部品の置き方の誤り', () => {
    const root = makeFixturePackage({
      'modes/poc/.claude/skills/skill-a/SKILL.md': 'x',
      'modes/poc/CLAUDE.md': 'x',
      'modes/poc/claude/skills/skill-a/template.md': '# 置き換え\n',
      'modes/poc/claude/skills/skill-a/template.md.patch': '<!-- karura:remove "# A のテンプレート" -->\n',
      'modes/poc/claude/skills/skill-b/template.md': '# 使わないスキル\n',
      'modes/poc/missing.md.patch': '<!-- karura:remove "# x" -->\n',
    });
    assert.deepEqual(composeFailures(root), [
      'modes/poc/.claude/: Parts cannot contain a folder named .claude. Use claude/ instead',
      'modes/poc/CLAUDE.md: Parts cannot contain a file named CLAUDE.md. To change CLAUDE.md, use CLAUDE.md.patch',
      'modes/poc/claude/skills/skill-a/template.md: .claude/skills/skill-a/template.md has both a replacement and a patch',
      'modes/poc/claude/skills/skill-b/template.md: .claude/skills/skill-b/template.md is a file of the skill skill-b, which the poc mode does not use',
      'modes/poc/missing.md.patch: missing.md is not in the base files',
    ]);
  });

  test('置き換え・パッチで artifacts-ja を変えると失敗する', () => {
    const replaced = makeFixturePackage({ 'modes/poc/claude/skills/skill-d/SKILL.md': makeSkillMd({ artifacts: ['成果物D2'], outputs: ['docs/d.md'] }) });
    assert.match(composeFailures(replaced).join('\n'), /The artifacts-ja of \.claude\/skills\/skill-d\/SKILL\.md cannot be changed/);
    const patched = makeFixturePackage({ 'modes/poc/claude/skills/skill-d/SKILL.md.patch': '<!-- karura:frontmatter "artifacts-ja" -->\nartifacts-ja:\n  - 成果物D2\n' });
    assert.match(composeFailures(patched).join('\n'), /The artifacts-ja of \.claude\/skills\/skill-d\/SKILL\.md cannot be changed/);
  });

  test('成果物フローとスキルの食い違い', () => {
    // 2 つのスキルの artifacts-ja に同じ成果物名がある
    assert.match(
      composeFailures(makeFixturePackage({ '.claude/skills/skill-x/SKILL.md': makeSkillMd({ artifacts: ['成果物A'] }) }), 'large').join('\n'),
      /\.claude\/skills\/skill-x\/SKILL\.md: The artifact "成果物A" in artifacts-ja is also in the skill skill-a/,
    );
    // ベースのスキルが、ベースの成果物フローに無い
    assert.match(
      composeFailures(makeFixturePackage({ '.claude/skills/skill-x/SKILL.md': makeSkillMd({ artifacts: ['成果物X'] }) }), 'large').join('\n'),
      /skill-x\/SKILL\.md: None of the artifacts in artifacts-ja \(成果物X\) are in the artifact flow /,
    );
    // モードで足したスキルが、そのモードの成果物フローに無い
    assert.match(
      composeFailures(makeFixturePackage({ 'modes/poc/claude/skills/skill-e/SKILL.md': makeSkillMd({ artifacts: ['成果物E'] }) })).join('\n'),
      /modes\/poc\/claude\/skills\/skill-e\/SKILL\.md: None of the artifacts in artifacts-ja \(成果物E\) are in the artifact flow /,
    );
    // 成果物フローを読めない
    assert.match(
      composeFailures(makeFixturePackage({ 'modes/poc/artifact-flow.drawio.svg': '<svg/>' })).join('\n'),
      /modes\/poc\/artifact-flow\.drawio\.svg: Cannot read the artifact flow/,
    );
  });

  test('モードの一覧と部品のフォルダの誤り', () => {
    assert.match(composeFailures(makeFixturePackage(), 'unknown').join('\n'), /The unknown mode is not in the list/);
    assert.match(composeFailures(makeFixturePackage({ 'modes/large/notes.md': '# メモ\n' })).join('\n'), /modes\/large\/notes\.md: The base mode \(large\) cannot have parts other than the artifact flow/);
    const brokenModes = makeFixturePackage({ 'modes/modes.json': JSON.stringify({ base: 'large', default: 'x', modes: [{ id: 'large', label: 'L', description: 'd', notice: 'n' }] }) });
    assert.match(composeFailures(brokenModes, 'large').join('\n'), /"default" must be one of the mode IDs \(large\)/);
    const unknownBase = makeFixturePackage({ 'modes/modes.json': JSON.stringify({ base: 'x', default: 'large', modes: [{ id: 'large', label: 'L', description: 'd', notice: 'n' }] }) });
    assert.match(composeFailures(unknownBase, 'large').join('\n'), /"base" must be one of the mode IDs \(large\)/);
  });

  test('modes.json を読めない・誤りがあるときは、パッケージの不備と分かる文言で止める', () => {
    // karura-mode スキルが、KARURA のパッケージの不備と見分けるのに使う文言(SKILL.md)
    assert.throws(() => loadModes(makeFixturePackage({ 'modes/modes.json': null })), { message: /^Cannot read modes\/modes\.json: / });
    assert.throws(() => loadModes(makeFixturePackage({ 'modes/modes.json': '{ "modes": [] }' })), { message: 'modes/modes.json is broken.' });
  });

  test('部品のフォルダが無いモードは、失敗にせず、ベースと同じファイルにする', () => {
    const withoutParts = makeFixturePackage({
      'modes/poc/artifact-flow.drawio.svg': null,
      'modes/poc/claude/skills/skill-a/SKILL.md.patch': null,
      'modes/poc/claude/skills/skill-a/poc-notes.md': null,
    });
    assert.deepEqual(composeFiles('poc', withoutParts), composeFiles('large', withoutParts));
  });

  test('パッチの置き方の誤り', () => {
    const root = makeFixturePackage({
      // 操作の行より前の行・操作の無いパッチ・Markdown 以外へのパッチ・使わないスキルへのパッチ
      'modes/poc/CLAUDE.md.patch': '<!-- modes/poc/CLAUDE.md.patch -->\n<!-- karura:append "# 規約" -->\n足す\n',
      'modes/poc/claude/skills/skill-a/template.md.patch': '\n\n',
      'modes/poc/claude/skills/tool/notes.txt': 'メモ\n',
      'modes/poc/claude/skills/tool/notes.txt.patch': '<!-- karura:append "# x" -->\n足す\n',
      'modes/poc/scripts/check.sh.patch': '<!-- karura:append "# x" -->\n足す\n',
      'modes/poc/claude/skills/skill-b/SKILL.md.patch': '<!-- karura:append "# スキル" -->\n足す\n',
      'scripts/check.sh': 'echo\n',
      'package.json': JSON.stringify({ version: '0.0.0', files: ['modes', '.claude', 'CLAUDE.md', 'scripts/check.sh'] }),
    });
    assert.deepEqual(composeFailures(root), [
      'modes/poc/claude/skills/tool/notes.txt: .claude/skills/tool/notes.txt has both a replacement and a patch',
      'modes/poc/claude/skills/skill-a/template.md.patch:1: The patch has no operation lines',
      'modes/poc/claude/skills/skill-b/SKILL.md.patch: .claude/skills/skill-b/SKILL.md is a file of the skill skill-b, which the poc mode does not use',
      'modes/poc/claude/skills/tool/notes.txt.patch: .claude/skills/tool/notes.txt is not a Markdown file. To change it, use a replacement',
      'modes/poc/CLAUDE.md.patch:1: There is text before the first operation line',
      'modes/poc/scripts/check.sh.patch: scripts/check.sh is not a Markdown file. To change it, use a replacement',
    ]);
  });

});
