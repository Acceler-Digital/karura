// 合成(cli/src/composition/)のテスト。モードの違いは、小さなパッケージ(fixture-package.ts)で確かめる
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { ComposeError, composeFiles, composeMode, listBaseFiles, skillOf } from '../../src/composition/compose.ts';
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

  // 図の箱の名前と SKILL.md の artifacts-ja が食い違うと、そのスキルは何も示さずに入らなくなるため、入らないスキルをここに書いて比べる
  test('中小規模と PoC に入らないスキルは、次のとおり', () => {
    const skillsOf = (mode: string) => new Set(composeFiles(mode).map((file) => skillOf(file.path)).filter((skill) => skill !== null));
    const missingSkills = (mode: string) => [...skillsOf('large')].filter((skill) => !skillsOf(mode).has(skill)).sort();
    const missingInMedium = [
      'd1-domain-common-requirement-document',
      'd1-domain-definition-document',
      'd1-domain-requirement-document',
      'd1-screen-concepts',
      'd2-c4-level1-sequences',
      'd2-conceptual-data-model',
      'd2-external-system-list',
    ];
    assert.deepEqual(missingSkills('medium'), missingInMedium);
    assert.deepEqual(
      missingSkills('poc'),
      [
        ...missingInMedium,
        'd1-actor-list',
        'd1-business-requirement-document',
        'd1-product-requirement-document',
        'd2-c4-level1-system-context',
        'd2-non-functional-requirements',
        'd3-application-architecture',
        'd8-system-test-plan',
        'd9-test-specification',
      ].sort(),
    );
  });

  test('modes/ は導入先に書かない', () => {
    assert.ok(composeFiles(loadModes().default).every((file) => !file.path.startsWith('modes/') && !file.path.startsWith('cli/')));
  });
});

describe('成果物フローの置き場所', () => {
  const FLOW_IN_PROJECT = 'docs/D0.project-management/artifact-flow.drawio.svg';

  test('どのモードも、modes/<モード ID>/ の成果物フローを、導入先の docs/ に書く', () => {
    const root = makeFixturePackage();
    for (const mode of ['large', 'poc']) {
      assert.equal(textOf(root, mode, FLOW_IN_PROJECT), fs.readFileSync(path.join(root, 'modes', mode, 'artifact-flow.drawio.svg'), 'utf8'));
      assert.ok(!pathsOf(root, mode).includes('artifact-flow.drawio.svg'), '導入先の直下には書かない');
    }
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

describe('合成の失敗', () => {
  test('部品の置き方の誤り', () => {
    const root = makeFixturePackage({
      'modes/poc/.claude/skills/skill-a/SKILL.md': 'x',
      'modes/poc/CLAUDE.md': 'x',
      'modes/poc/claude/skills/skill-b/template.md': '# 使わないスキル\n',
    });
    assert.deepEqual(composeFailures(root), [
      'modes/poc/.claude/: Parts cannot contain a folder named .claude. Use claude/ instead',
      'modes/poc/CLAUDE.md: Parts cannot contain a file named CLAUDE.md. CLAUDE.md is the same in every mode',
      'modes/poc/claude/skills/skill-b/template.md: .claude/skills/skill-b/template.md is a file of the skill skill-b, which the poc mode does not use',
    ]);
  });

  test('置き換えで artifacts-ja を変えると失敗する', () => {
    const replaced = makeFixturePackage({ 'modes/poc/claude/skills/skill-d/SKILL.md': makeSkillMd({ artifacts: ['成果物D2'], outputs: ['docs/d.md'] }) });
    assert.match(composeFailures(replaced).join('\n'), /The artifacts-ja of \.claude\/skills\/skill-d\/SKILL\.md cannot be changed/);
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
    const brokenModes = makeFixturePackage({ 'modes/modes.json': JSON.stringify({ base: 'large', default: 'x', modes: [{ id: 'large', label: 'L', labelJa: '大', description: 'd', notice: 'n' }] }) });
    assert.match(composeFailures(brokenModes, 'large').join('\n'), /"default" must be one of the mode IDs \(large\)/);
    const unknownBase = makeFixturePackage({ 'modes/modes.json': JSON.stringify({ base: 'x', default: 'large', modes: [{ id: 'large', label: 'L', labelJa: '大', description: 'd', notice: 'n' }] }) });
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
      'modes/poc/claude/skills/skill-a/SKILL.md': null,
      'modes/poc/claude/skills/skill-a/poc-notes.md': null,
    });
    assert.deepEqual(composeFiles('poc', withoutParts), composeFiles('large', withoutParts));
  });
});
