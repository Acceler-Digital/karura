// モードの変更の計画と適用(cli/src/mode-change/)のテスト。モードの違いは、小さなパッケージ(fixture-package.ts)で確かめる
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { composeFiles } from '../../src/composition/compose.ts';
import { loadModes } from '../../src/composition/mode-list.ts';
import { KaruraError } from '../../src/errors.ts';
import { applyInitPlan } from '../../src/init/apply.ts';
import { planInit } from '../../src/init/plan.ts';
import { applyModeChange, toBackupPath, type FileOperations, type ModeChangeAnswers } from '../../src/mode-change/apply.ts';
import { readOutputPaths } from '../../src/mode-change/artifacts.ts';
import { planModeChange } from '../../src/mode-change/plan.ts';
import { chooseStamp, diffOf, toPlanJson, writeReport } from '../../src/mode-change/report.ts';
import { createUnifiedDiff } from '../../src/mode-change/unified-diff.ts';
import { MANIFEST_FILE, readManifest, sha256 } from '../../src/target-project/manifest.ts';
import { exists, makeProject, makeTempDir, readJson, readText, writeFile } from '../helpers.ts';
import { MODES, composedText, makeFixturePackage, makeFlowSvg, makeSkillMd } from '../fixture-package.ts';

const SKILL_A = '.claude/skills/skill-a/SKILL.md';
const SKILL_B = '.claude/skills/skill-b/SKILL.md';
const POC_NOTES = '.claude/skills/skill-a/poc-notes.md';
const STAMP = '20261209-153000';
const BACKUP = `.karura/backup/${STAMP}`;
const KEEP: ModeChangeAnswers = { conflicts: 'keep', moveUnusedArtifacts: false };
const OVERWRITE: ModeChangeAnswers = { conflicts: 'overwrite', moveUnusedArtifacts: false };
// PoC で CLAUDE.md の中身が変わるパッケージを作るための部品
const POC_CLAUDE_MD_PATCH = { 'module/poc/CLAUDE.md.patch': '<!-- karura:append "# 規約" -->\nPoC では簡単に書く\n' };

/**
 * packageRoot のパッケージを mode で導入したプロジェクトを作る。
 * files で導入先にもともとあるファイルを置き、内容が違えば利用者のファイルを残して Karura の版を *.karura.* として置く
 */
function install(packageRoot: string, mode = 'large', files: Record<string, string> = {}): string {
  const dir = makeProject(files);
  applyInitPlan(planInit(dir, composeFiles(mode, packageRoot), mode, { keepExisting: true }));
  return dir;
}

function plan(packageRoot: string, dir: string, toMode = 'poc') {
  return planModeChange(dir, toMode, { manifest: readManifest(dir, loadModes(packageRoot)), packageRoot });
}

const decisionOf = (modePlan: ReturnType<typeof plan>, filePath: string) => {
  const file = modePlan.files.find((candidate) => candidate.path === filePath);
  return file ? [file.action, file.reason].filter(Boolean).join(':') : 'none';
};

describe('Karura のファイルの判定(仕様書 §7.3)', () => {
  const packageRoot = makeFixturePackage();

  test('ケース 1・4・5・9: 利用者が何も変えていない', () => {
    const modePlan = plan(packageRoot, install(packageRoot));
    assert.equal(decisionOf(modePlan, POC_NOTES), 'create');
    assert.equal(decisionOf(modePlan, 'CLAUDE.md'), 'skip');
    assert.equal(decisionOf(modePlan, SKILL_A), 'overwrite');
    assert.equal(decisionOf(modePlan, SKILL_B), 'delete');
  });

  test('ケース 2・6・10: 同じ内容のファイルがある / 修正した / 使わないファイルを修正した', () => {
    const dir = install(packageRoot);
    writeFile(dir, POC_NOTES, '# PoC のメモ\n');
    writeFile(dir, SKILL_A, '# 修正した\n');
    writeFile(dir, SKILL_B, '# 修正した\n');
    const modePlan = plan(packageRoot, dir);
    assert.equal(decisionOf(modePlan, POC_NOTES), 'skip');
    assert.equal(decisionOf(modePlan, SKILL_A), 'conflict:modified');
    assert.equal(decisionOf(modePlan, SKILL_B), 'conflict:modified-unused');
  });

  test('ケース 7: 修正したファイルは、新旧のモードで Karura の版が同じでも確認する', () => {
    const dir = install(packageRoot);
    writeFile(dir, 'CLAUDE.md', '# 修正した規約\n');
    assert.equal(decisionOf(plan(packageRoot, dir), 'CLAUDE.md'), 'conflict:modified-same');
    // 比べるのはファイルごとの中身。モードで中身が変わるなら、ケース 6 になる
    const changingPackage = makeFixturePackage(POC_CLAUDE_MD_PATCH);
    const changingDir = install(changingPackage);
    writeFile(changingDir, 'CLAUDE.md', '# 修正した規約\n');
    assert.equal(decisionOf(plan(changingPackage, changingDir), 'CLAUDE.md'), 'conflict:modified');
  });

  test('ケース 3・8・11: 同じパスに作った / 消した / 使わないファイルを消した', () => {
    const dir = install(packageRoot);
    writeFile(dir, POC_NOTES, '# 自分のメモ\n');
    fs.rmSync(path.join(dir, SKILL_A));
    fs.rmSync(path.join(dir, SKILL_B));
    const modePlan = plan(packageRoot, dir);
    assert.equal(decisionOf(modePlan, POC_NOTES), 'conflict:user-created');
    assert.equal(decisionOf(modePlan, SKILL_A), 'restore');
    assert.equal(decisionOf(modePlan, SKILL_B), 'none');
  });

  test('確認の対象の差分は、6・7・10 は今のモードの版と、3 は新しいモードの版と比べる', () => {
    const dir = install(packageRoot);
    writeFile(dir, SKILL_A, '# 修正した\n');
    writeFile(dir, 'CLAUDE.md', '# 修正した規約\n');
    writeFile(dir, POC_NOTES, '# 自分のメモ\n');
    const modePlan = plan(packageRoot, dir);
    const diffAt = (filePath: string) => diffOf(modePlan.files.find((file) => file.path === filePath)!);
    assert.match(diffAt(SKILL_A), /^--- \.claude\/skills\/skill-a\/SKILL\.md \(written by KARURA in the large mode\)\n\+\+\+ .* \(your file\)\n/);
    assert.match(diffAt(SKILL_A), /^\+# 修正した$/m);
    assert.match(diffAt('CLAUDE.md'), /^--- CLAUDE\.md \(written by KARURA in the large mode\)\n\+\+\+ CLAUDE\.md \(your file\)\n/);
    assert.match(diffAt('CLAUDE.md'), /^\+# 修正した規約$/m);
    assert.match(diffAt(POC_NOTES), /\(KARURA's version for the poc mode\)\n.*\n@@ -1,1 \+1,1 @@\n-# PoC のメモ\n\+# 自分のメモ\n$/);
  });
});

describe('適用(仕様書 §7.9)', () => {
  const packageRoot = makeFixturePackage();

  test('確認の対象がなければ、新しいモードの合成結果と同じにし、台帳と設定を書き直す', () => {
    const dir = install(packageRoot);
    const result = applyModeChange(plan(packageRoot, dir), { moveUnusedArtifacts: false }, { stamp: STAMP });
    assert.equal(result.backupDir, null);
    assert.ok(!exists(dir, '.karura/backup'), '写すものが無ければ、退避用のフォルダは作らない');
    assert.ok(!exists(dir, '.claude/skills/skill-b'), '消して空になったフォルダも消す');
    assert.equal(readText(dir, SKILL_A), composedText(packageRoot, 'poc', SKILL_A));
    assert.equal(readJson(dir, MANIFEST_FILE).mode, 'poc');
    const { files } = readJson(dir, MANIFEST_FILE);
    assert.deepEqual(Object.keys(files), composeFiles('poc', packageRoot).map((file) => file.path));
    for (const [filePath, hash] of Object.entries(files)) assert.equal(hash, sha256(fs.readFileSync(path.join(dir, filePath))), filePath);
  });

  test('「残す」なら、利用者のファイルを残し、Karura の版を *.karura.* として横に置く', () => {
    const dir = install(packageRoot);
    writeFile(dir, SKILL_A, '# 修正した\n');
    writeFile(dir, SKILL_B, '# 修正した\n');
    const result = applyModeChange(plan(packageRoot, dir), KEEP, { stamp: STAMP });
    assert.equal(readText(dir, SKILL_A), '# 修正した\n');
    assert.equal(readText(dir, '.claude/skills/skill-a/SKILL.karura.md'), composedText(packageRoot, 'poc', SKILL_A));
    assert.equal(readText(dir, SKILL_B), '# 修正した\n', '使わないファイルも残す');
    assert.deepEqual(result.karuraCopies, [{ path: '.claude/skills/skill-a/SKILL.karura.md', originalPath: SKILL_A }]);
    const { files } = readJson(dir, MANIFEST_FILE);
    assert.ok(Object.hasOwn(files, '.claude/skills/skill-a/SKILL.karura.md'));
    assert.ok(!Object.hasOwn(files, SKILL_A) && !Object.hasOwn(files, SKILL_B), '残した利用者のファイルは台帳に載せない');
  });

  test('「上書き」なら、利用者のファイルを退避用のフォルダへ写してから、上書き・削除する', () => {
    const claudeMdPackage = makeFixturePackage(POC_CLAUDE_MD_PATCH);
    const dir = install(claudeMdPackage);
    writeFile(dir, SKILL_A, '# 修正した A\n');
    writeFile(dir, SKILL_B, '# 修正した B\n');
    writeFile(dir, 'CLAUDE.md', '# 修正した規約\n');
    const result = applyModeChange(plan(claudeMdPackage, dir), OVERWRITE, { stamp: STAMP });
    assert.equal(result.backupDir, `${BACKUP}/`);
    assert.equal(readText(dir, SKILL_A), composedText(claudeMdPackage, 'poc', SKILL_A));
    assert.equal(readText(dir, 'CLAUDE.md'), composedText(claudeMdPackage, 'poc', 'CLAUDE.md'));
    assert.ok(!exists(dir, SKILL_B));
    // 名前が .claude のフォルダと CLAUDE.md は、後ろに .bk を付けて写す
    assert.equal(readText(dir, `${BACKUP}/.claude.bk/skills/skill-a/SKILL.md`), '# 修正した A\n');
    assert.equal(readText(dir, `${BACKUP}/.claude.bk/skills/skill-b/SKILL.md`), '# 修正した B\n');
    assert.equal(readText(dir, `${BACKUP}/CLAUDE.md.bk`), '# 修正した規約\n');
    assert.equal(readJson(dir, `${BACKUP}/.karura/manifest.json`).mode, 'large', '変更前の台帳も写す');
  });

  test('Karura の版が変わらないファイル(ケース 7)は、「残す」ならそのまま残し、「上書き」なら退避してから Karura の版にする', () => {
    const keepDir = install(packageRoot);
    const recordedHash = readJson(keepDir, MANIFEST_FILE).files['CLAUDE.md'];
    writeFile(keepDir, 'CLAUDE.md', '# 修正した規約\n');
    const kept = applyModeChange(plan(packageRoot, keepDir), KEEP, { stamp: STAMP });
    assert.equal(readText(keepDir, 'CLAUDE.md'), '# 修正した規約\n');
    assert.ok(!exists(keepDir, 'CLAUDE.karura.md'), 'Karura の版は変わらないので、横に置かない');
    assert.deepEqual(kept.karuraCopies, []);
    assert.equal(readJson(keepDir, MANIFEST_FILE).files['CLAUDE.md'], recordedHash, '次のモード変更でも修正したファイルと分かるよう、Karura の版のハッシュを残す');
    assert.equal(decisionOf(plan(packageRoot, keepDir, 'large'), 'CLAUDE.md'), 'conflict:modified-same', '次のモード変更でも確認する');

    const overwriteDir = install(packageRoot);
    writeFile(overwriteDir, 'CLAUDE.md', '# 修正した規約\n');
    applyModeChange(plan(packageRoot, overwriteDir), OVERWRITE, { stamp: STAMP });
    assert.equal(readText(overwriteDir, 'CLAUDE.md'), composedText(packageRoot, 'poc', 'CLAUDE.md'));
    assert.equal(readText(overwriteDir, `${BACKUP}/CLAUDE.md.bk`), '# 修正した規約\n');
  });

  test('前回置いた *.karura.* は、元のファイルの確認の答えに合わせて書き直すか消す(仕様書 §7.4)', () => {
    const dir = install(packageRoot);
    writeFile(dir, SKILL_A, '# 修正した\n');
    applyModeChange(plan(packageRoot, dir), KEEP, { stamp: STAMP });
    const copyPath = '.claude/skills/skill-a/SKILL.karura.md';

    // 大規模に戻すとき、残した利用者のファイルは「利用者が作ったファイル」として確認の対象になる
    const backPlan = plan(packageRoot, dir, 'large');
    assert.equal(decisionOf(backPlan, SKILL_A), 'conflict:user-created');
    applyModeChange(backPlan, KEEP, { stamp: `${STAMP}-2` });
    assert.equal(readText(dir, copyPath), composedText(packageRoot, 'large', SKILL_A), '残すなら、新しいモードの版で書き直す');

    // 利用者のファイルを消してから PoC に戻すと、確認の対象にならないので、*.karura.* は消す
    fs.rmSync(path.join(dir, SKILL_A));
    const removePlan = plan(packageRoot, dir);
    assert.deepEqual(toPlanJson(removePlan).files.find((file) => file.path === copyPath), { path: copyPath, action: 'delete' });
    applyModeChange(removePlan, KEEP, { stamp: `${STAMP}-3` });
    assert.ok(!exists(dir, copyPath));
  });

  test('取り込んで消した *.karura.* の元のファイルは、以後、Karura の版が変われば修正したファイルとして確認する(仕様書 §7.4)', () => {
    // 部品を持たない(large と同じ中身の)モード mid を足したパッケージ。PoC だけ CLAUDE.md が違う
    const modes = { ...MODES, modes: [...MODES.modes, { id: 'mid', label: 'Mid', description: 'For tests.', notice: 'Mid notice.' }] };
    const threeModes = makeFixturePackage({ ...POC_CLAUDE_MD_PATCH, 'module/modes.json': JSON.stringify(modes) });
    const dir = install(threeModes, 'large', { 'CLAUDE.md': '# 自分の規約\n' });
    fs.rmSync(path.join(dir, 'CLAUDE.karura.md'));
    // mid の CLAUDE.md は large と同じなので、ケース 7 と同じく確認する。「残す」なら、取り込んだとみなし、元のパスを台帳に記録する
    const toMid = plan(threeModes, dir, 'mid');
    assert.equal(decisionOf(toMid, 'CLAUDE.md'), 'conflict:modified-same');
    applyModeChange(toMid, KEEP, { stamp: STAMP });
    assert.equal(readJson(dir, MANIFEST_FILE).files['CLAUDE.md'], sha256(Buffer.from(composedText(threeModes, 'mid', 'CLAUDE.md'))));
    // PoC の CLAUDE.md は違うので、利用者が修正した Karura のファイルとして確認する(ケース 6)
    assert.equal(decisionOf(plan(threeModes, dir, 'poc'), 'CLAUDE.md'), 'conflict:modified');
  });

  test('前回「残す」を選んだファイルは、Karura の版が変わらなくても確認し、「残す」なら前回の答えのまま扱う(仕様書 §7.4)', () => {
    const copyPath = 'CLAUDE.karura.md';
    const copyOf = (modePlan: ReturnType<typeof plan>) => toPlanJson(modePlan).files.find((file) => file.path === copyPath);
    const dir = install(packageRoot, 'large', { 'CLAUDE.md': '# 自分の規約\n' });
    const modePlan = plan(packageRoot, dir);
    assert.equal(decisionOf(modePlan, 'CLAUDE.md'), 'conflict:modified-same');
    assert.equal(copyOf(modePlan), undefined, '元のファイルの答えで扱いが決まる *.karura.* は、元のファイルの確認に含めて示さない');
    const result = applyModeChange(modePlan, KEEP, { stamp: STAMP });
    assert.equal(readText(dir, 'CLAUDE.md'), '# 自分の規約\n');
    assert.equal(readText(dir, copyPath), composedText(packageRoot, 'poc', 'CLAUDE.md'));
    assert.deepEqual(result.karuraCopies, [{ path: copyPath, originalPath: 'CLAUDE.md' }]);
    const { files } = readJson(dir, MANIFEST_FILE);
    assert.ok(Object.hasOwn(files, copyPath) && !Object.hasOwn(files, 'CLAUDE.md'));

    // *.karura.* を修正していれば、「残す」でも、退避してから新しいモードの版で書き直す
    writeFile(dir, copyPath, '# 書き換えた\n');
    applyModeChange(plan(packageRoot, dir, 'large'), KEEP, { stamp: STAMP });
    assert.equal(readText(dir, `${BACKUP}/${copyPath}`), '# 書き換えた\n');
    assert.equal(readText(dir, copyPath), composedText(packageRoot, 'large', 'CLAUDE.md'));

    // *.karura.* を消していれば、取り込んだとみなして作り直さない。以後は元のパスを Karura のファイルとして台帳に記録する
    fs.rmSync(path.join(dir, copyPath));
    const mergedPlan = plan(packageRoot, dir);
    assert.equal(decisionOf(mergedPlan, 'CLAUDE.md'), 'conflict:modified-same');
    assert.equal(copyOf(mergedPlan), undefined);
    applyModeChange(mergedPlan, KEEP, { stamp: chooseStamp(dir) });
    assert.ok(!exists(dir, copyPath));
    const mergedFiles = readJson(dir, MANIFEST_FILE).files;
    assert.equal(mergedFiles['CLAUDE.md'], sha256(Buffer.from(composedText(packageRoot, 'poc', 'CLAUDE.md'))));
    assert.ok(!Object.hasOwn(mergedFiles, copyPath));
    // 以後は利用者が修正した Karura のファイルとして判定する(ケース 7)
    assert.equal(decisionOf(plan(packageRoot, dir, 'large'), 'CLAUDE.md'), 'conflict:modified-same');

    // 「上書き」なら、利用者のファイルを退避して Karura の版にし、*.karura.* を消す
    const overwriteDir = install(packageRoot, 'large', { 'CLAUDE.md': '# 自分の規約\n' });
    const overwritten = applyModeChange(plan(packageRoot, overwriteDir), OVERWRITE, { stamp: STAMP });
    assert.equal(readText(overwriteDir, 'CLAUDE.md'), composedText(packageRoot, 'poc', 'CLAUDE.md'));
    assert.equal(readText(overwriteDir, `${BACKUP}/CLAUDE.md.bk`), '# 自分の規約\n');
    assert.ok(!exists(overwriteDir, copyPath));
    assert.deepEqual(overwritten.karuraCopies, []);

    // Karura の版が変わるなら、利用者が作ったファイルとして確認の対象になる
    const claudeMdPackage = makeFixturePackage(POC_CLAUDE_MD_PATCH);
    const changingDir = install(claudeMdPackage, 'large', { 'CLAUDE.md': '# 自分の規約\n' });
    assert.equal(decisionOf(plan(claudeMdPackage, changingDir), 'CLAUDE.md'), 'conflict:user-created');
  });
});

describe('成果物の判定(仕様書 §7.5)', () => {
  const packageRoot = makeFixturePackage();
  const projectWithArtifacts = () =>
    install(packageRoot, 'large', {
      'docs/a.md': '# A\n',
      'docs/reqs/hearing.md': '# B のひとつ\n',
      'docs/reqs/common.md': '# C\n',
      'docs/notes.txt': '成果物ではないファイル\n',
    });

  test('使わなくなる・作り方が変わる・まだ無い成果物に分ける。完全に一致するパスを先にする', () => {
    const { artifacts } = plan(packageRoot, projectWithArtifacts());
    assert.deepEqual(artifacts, {
      // docs/reqs/common.md は B の <name> にも当てはまるが、C の出力パスと完全に一致するので C の成果物
      unused: [{ path: 'docs/reqs/hearing.md', name: '成果物B' }],
      changed: [{ path: 'docs/a.md', name: '成果物A', skill: 'skill-a' }],
      missing: [{ path: 'docs/d.md', name: '成果物D', skill: 'skill-d' }],
    });
  });

  test('移すと答えたら、使わなくなる成果物を退避用のフォルダへ移す', () => {
    const dir = projectWithArtifacts();
    const result = applyModeChange(plan(packageRoot, dir), { moveUnusedArtifacts: true }, { stamp: STAMP });
    assert.equal(result.backupDir, `${BACKUP}/`);
    assert.ok(!exists(dir, 'docs/reqs/hearing.md'));
    assert.equal(readText(dir, `${BACKUP}/docs/reqs/hearing.md`), '# B のひとつ\n');
    assert.ok(exists(dir, 'docs/reqs/common.md'));
  });

  test('1 つのスキルの成果物が成果物フローに 2 つあっても、スキルの成果物として 1 つにまとめる', () => {
    const twoBoxPackage = makeFixturePackage({
      '.claude/skills/skill-d/SKILL.md': makeSkillMd({ artifacts: ['成果物D', '成果物E'], outputs: ['docs/d.md'] }),
      'module/poc/docs/D0.project-management/artifact-flow.drawio.svg': makeFlowSvg(['成果物A', '成果物C', '成果物D', '成果物E']),
    });
    const missingOfSkillD = (dir: string) => plan(twoBoxPackage, dir).artifacts.missing.filter(({ skill }) => skill === 'skill-d');
    assert.deepEqual(missingOfSkillD(install(twoBoxPackage, 'large', { 'docs/d.md': '# D\n' })), [], 'ファイルがあれば、まだ無いとしない');
    assert.deepEqual(missingOfSkillD(install(twoBoxPackage)), [{ path: 'docs/d.md', name: '成果物D', skill: 'skill-d' }], '同じパスを 2 回示さない');
  });

  test('出力パスは「outputする成果物」の表の、docs/ で始まるインラインコードから読む', () => {
    const skillMd = `${makeSkillMd({ outputs: ['docs/x.md', 'docs/y/<id>.md'] })}\n## 使用するテンプレート\n\n| \`docs/z.md\` | 対象外 |\n`;
    assert.deepEqual(readOutputPaths(skillMd), ['docs/x.md', 'docs/y/<id>.md']);
  });
});

describe('適用できないとき(仕様書 §9)', () => {
  const packageRoot = makeFixturePackage();
  const assertNothingChanged = (dir: string) => assert.equal(readJson(dir, MANIFEST_FILE).mode, 'large');

  test('使わなくなる成果物は、移すと答えたときだけ、確認の間に変わっていないかを確かめる', () => {
    const dir = install(packageRoot, 'large', { 'docs/reqs/hearing.md': '# B のひとつ\n' });
    const modePlan = plan(packageRoot, dir);
    writeFile(dir, 'docs/reqs/hearing.md', '# 確認の間に直した\n');
    assert.throws(() => applyModeChange(modePlan, { moveUnusedArtifacts: true }, { stamp: STAMP }), /The following files changed while you were answering/);
    // 移さないなら、その場に残すだけで触らないので止めない
    applyModeChange(modePlan, { moveUnusedArtifacts: false }, { stamp: STAMP });
    assert.equal(readText(dir, 'docs/reqs/hearing.md'), '# 確認の間に直した\n');
    assert.equal(readJson(dir, MANIFEST_FILE).mode, 'poc');
  });

  test('確認の間にファイルが変わったら、何も変えずに止める', () => {
    const dir = install(packageRoot);
    const modePlan = plan(packageRoot, dir);
    writeFile(dir, SKILL_A, '# 確認の間に修正した\n');
    assert.throws(() => applyModeChange(modePlan, KEEP, { stamp: STAMP }), (error: unknown) => {
      assert.ok(error instanceof KaruraError);
      assert.match(error.message, /The following files changed while you were answering/);
      assert.deepEqual(error.details, [`  ${SKILL_A}`, 'Run the same command again, and check the new plan.']);
      return true;
    });
    assertNothingChanged(dir);
  });

  test('settings.json が JSON として読めなければ、計画を作る前に止める', () => {
    const dir = install(packageRoot);
    writeFile(dir, '.claude/settings.json', '{ 壊れた JSON');
    assert.throws(() => plan(packageRoot, dir), (error: unknown) => {
      assert.ok(error instanceof KaruraError && !error.changed);
      assert.equal(error.message, '.claude/settings.json is broken: not valid JSON.');
      assert.deepEqual(error.details, ['Fix the JSON in the file, then run again.']);
      return true;
    });
  });

  test('書き込めないファイルがあれば、すべてを並べて、何も変えずに止める', () => {
    const dir = install(packageRoot);
    const linkTo = (filePath: string) => {
      const outsideFile = path.join(makeTempDir(), 'outside.md');
      fs.writeFileSync(outsideFile, fs.readFileSync(path.join(dir, filePath)));
      fs.rmSync(path.join(dir, filePath));
      fs.linkSync(outsideFile, path.join(dir, filePath));
    };
    linkTo(SKILL_A);
    linkTo(SKILL_B);
    assert.throws(() => applyModeChange(plan(packageRoot, dir), KEEP, { stamp: STAMP }), (error: unknown) => {
      assert.ok(error instanceof KaruraError && !error.changed);
      // karura-mode スキルが、何も変わっていない失敗と見分けるのに使う文言(SKILL.md)
      assert.equal(error.message, 'Cannot change the mode because the following files cannot be written:');
      assert.deepEqual(error.details, [
        `  ${SKILL_A} (hard-linked to another file)`,
        `  ${SKILL_B} (hard-linked to another file)`,
        'Fix or remove them, then run again.',
      ]);
      return true;
    });
    assertNothingChanged(dir);
  });

  test('途中で失敗したら、その場で止める。もう一度実行すれば、最後まで終えた場合と同じ状態になる', () => {
    const dir = projectWithArtifactsAndChanges();
    let writes = 0;
    const failingOperations: FileOperations = {
      writeFile: (filePath, content) => {
        if (++writes === 2) throw Object.assign(new Error(`EBUSY: resource busy or locked, open '${filePath}'`), { code: 'EBUSY' });
        fs.writeFileSync(filePath, content);
      },
      copyFile: fs.copyFileSync,
      rm: (filePath) => fs.rmSync(filePath),
      rename: fs.renameSync,
    };
    const answers: ModeChangeAnswers = { conflicts: 'overwrite', moveUnusedArtifacts: true };
    assert.throws(() => applyModeChange(plan(packageRoot, dir), answers, { stamp: STAMP, fileOperations: failingOperations }), (error: unknown) => {
      assert.ok(error instanceof KaruraError && error.changed);
      // karura-mode スキルが、途中で止まった失敗と見分けるのに使う文言(SKILL.md)
      assert.equal(error.message, 'Could not finish changing the mode.');
      assert.match(error.details[0]!,/^ {2}Could not write \S+: EBUSY: resource busy or locked$/);
      assert.deepEqual(error.details.slice(1), [
        `Your files are backed up in ${BACKUP}/.`,
        'Close any app that is using the file, then run the same command again to finish.',
      ]);
      return true;
    });
    assertNothingChanged(dir);

    // もう一度実行する。書き終えたファイルは「そのまま」になり、確認の対象にならない
    const rerunPlan = plan(packageRoot, dir);
    assert.ok(rerunPlan.files.every((file) => file.action !== 'conflict'), JSON.stringify(rerunPlan.files));
    applyModeChange(rerunPlan, answers, { stamp: chooseStamp(dir) });

    const cleanDir = projectWithArtifactsAndChanges();
    applyModeChange(plan(packageRoot, cleanDir), answers, { stamp: STAMP });
    assert.deepEqual(readJson(dir, MANIFEST_FILE), readJson(cleanDir, MANIFEST_FILE));
    assert.equal(readJson(dir, MANIFEST_FILE).mode, 'poc');
    assert.ok(!exists(dir, 'docs/reqs/hearing.md'));
  });

  test('最初の書き込みで失敗したら、退避を終えていても、何も変えていないと示す', () => {
    const dir = projectWithArtifactsAndChanges();
    const failingOperations: FileOperations = {
      writeFile: (filePath) => {
        throw Object.assign(new Error(`EBUSY: resource busy or locked, open '${filePath}'`), { code: 'EBUSY' });
      },
      copyFile: fs.copyFileSync,
      rm: (filePath) => fs.rmSync(filePath),
      rename: fs.renameSync,
    };
    const answers: ModeChangeAnswers = { conflicts: 'overwrite', moveUnusedArtifacts: true };
    assert.throws(() => applyModeChange(plan(packageRoot, dir), answers, { stamp: STAMP, fileOperations: failingOperations }), (error: unknown) => {
      assert.ok(error instanceof KaruraError && !error.changed);
      assert.deepEqual(error.details.slice(1), [
        `Your files are backed up in ${BACKUP}/.`,
        'Close any app that is using the file, then run the same command again to finish.',
      ]);
      return true;
    });
    assertNothingChanged(dir);
  });

  function projectWithArtifactsAndChanges(): string {
    const dir = install(packageRoot, 'large', { 'docs/reqs/hearing.md': '# B のひとつ\n' });
    writeFile(dir, SKILL_A, '# 修正した\n');
    return dir;
  }
});

describe('差分のレポートと退避用のフォルダ(仕様書 §7.7・§4.6)', () => {
  test('レポートの先頭に、変更前後のモード・バージョン・日時を書き、確認の対象の差分を並べる', () => {
    const packageRoot = makeFixturePackage();
    const dir = install(packageRoot);
    writeFile(dir, SKILL_A, '# 修正した\n');
    const reportPath = writeReport(plan(packageRoot, dir), STAMP, new Date(2026, 11, 9, 15, 30, 0));
    assert.equal(reportPath, `.karura/reports/mode-change-${STAMP}.diff`);
    const report = readText(dir, reportPath);
    assert.ok(report.startsWith('# KARURA mode change diff report\n# From: Large (large)\n# To: PoC (poc)\n# KARURA version: '));
    assert.match(report, /^# Created: 2026-12-09 15:30:00$/m);
    assert.match(report, /^--- \.claude\/skills\/skill-a\/SKILL\.md \(written by KARURA in the large mode\)$/m);
  });

  test('レポートを書けなければ、書けない理由を示して止める', () => {
    const packageRoot = makeFixturePackage();
    const dir = install(packageRoot);
    writeFile(dir, SKILL_A, '# 修正した\n');
    // フォルダを作る位置にファイルがある
    writeFile(dir, '.karura/reports', 'ファイル\n');
    assert.throws(() => writeReport(plan(packageRoot, dir), STAMP), (error: unknown) => {
      assert.ok(error instanceof KaruraError && !error.changed);
      assert.match(error.message, /^Cannot write the diff report: /);
      assert.deepEqual(error.details, [`  .karura/reports/mode-change-${STAMP}.diff`, 'Make .karura/reports/ writable, then run again.']);
      return true;
    });
  });

  test('レポートのフォルダがシンボリックリンクなら、たどらずに止める', () => {
    const packageRoot = makeFixturePackage();
    const dir = install(packageRoot);
    writeFile(dir, SKILL_A, '# 修正した\n');
    const outsideDir = makeTempDir();
    // Windows でも管理者の権限なしに作れるよう、ジャンクションにする。Windows 以外では、ふつうのシンボリックリンクになる
    fs.symlinkSync(outsideDir, path.join(dir, '.karura/reports'), 'junction');
    assert.throws(() => writeReport(plan(packageRoot, dir), STAMP), (error: unknown) => {
      assert.ok(error instanceof KaruraError && !error.changed);
      assert.equal(error.message, 'Cannot write the diff report: .karura/reports is a symbolic link');
      return true;
    });
    assert.deepEqual(fs.readdirSync(outsideDir), []);
  });

  test('日時は YYYYMMDD-HHmmss。同じ名前があれば -2・-3 を付ける', () => {
    const dir = makeTempDir();
    const now = new Date(2026, 11, 9, 15, 30, 0);
    assert.equal(chooseStamp(dir, now), STAMP);
    writeFile(dir, `.karura/reports/mode-change-${STAMP}.diff`, '');
    assert.equal(chooseStamp(dir, now), `${STAMP}-2`);
    fs.mkdirSync(path.join(dir, `.karura/backup/${STAMP}-2`), { recursive: true });
    assert.equal(chooseStamp(dir, now), `${STAMP}-3`);
  });

  test('退避用のフォルダでは、名前が .claude のフォルダと CLAUDE.md の後ろに .bk を付ける', () => {
    assert.equal(toBackupPath('.claude/skills/x/SKILL.md'), '.claude.bk/skills/x/SKILL.md');
    assert.equal(toBackupPath('CLAUDE.md'), 'CLAUDE.md.bk');
    assert.equal(toBackupPath('docs/sub/CLAUDE.md'), 'docs/sub/CLAUDE.md.bk');
    assert.equal(toBackupPath('docs/a.md'), 'docs/a.md');
  });
});

describe('統一差分', () => {
  const diff = (a: string, b: string) => createUnifiedDiff(Buffer.from(a), Buffer.from(b), 'old', 'new');

  test('変わった行の前後 3 行を文脈として示す', () => {
    const lines = Array.from({ length: 10 }, (_, index) => `line${index + 1}`);
    const changed = lines.map((line) => (line === 'line5' ? 'LINE5' : line));
    assert.equal(
      diff(`${lines.join('\n')}\n`, `${changed.join('\n')}\n`),
      '--- old\n+++ new\n@@ -2,7 +2,7 @@\n line2\n line3\n line4\n-line5\n+LINE5\n line6\n line7\n line8\n',
    );
  });

  test('同じなら空、末尾の改行の有無も示す', () => {
    assert.equal(diff('a\n', 'a\n'), '');
    assert.equal(diff('a\n', 'a'), '--- old\n+++ new\n@@ -1,1 +1,1 @@\n-a\n+a\n\\ No newline at end of file\n');
  });
});
