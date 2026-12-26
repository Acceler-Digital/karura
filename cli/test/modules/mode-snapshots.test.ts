// ベース以外のモードの合成結果を、リポジトリに置いたスナップショットと比べる(仕様書 §5.9・§10.8)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { ComposeError, composeFiles } from '../../src/composition/compose.ts';
import { sha256 } from '../../src/target-project/manifest.ts';
import { makeFixturePackage } from '../fixture-package.ts';
import { makeTempDir } from '../helpers.ts';
import {
  DIFFERING_FILES_DIR,
  HASHES_FILE,
  SNAPSHOTS_DIR,
  UPDATE_COMMAND,
  buildModeSnapshot,
  listSnapshotModes,
  readSnapshotDir,
  toSnapshotPath,
  writeModeSnapshots,
} from '../mode-snapshots.ts';

// スナップショットとの違いを「missing / unexpected / changed <パス>」の形で並べる
function findDifferences(expected: Map<string, Buffer>, actual: Map<string, Buffer>): string[] {
  const differences: string[] = [];
  for (const [relativePath, content] of expected) {
    const actualContent = actual.get(relativePath);
    if (actualContent === undefined) differences.push(`missing ${relativePath}`);
    else if (!actualContent.equals(content)) differences.push(`changed ${relativePath}`);
  }
  for (const relativePath of actual.keys()) {
    if (!expected.has(relativePath)) differences.push(`unexpected ${relativePath}`);
  }
  return differences;
}

const mismatch = (mode: string) =>
  `モード「${mode}」の合成結果が、cli/test/snapshots/${mode}/と違います。` +
  `意図した変更なら、${UPDATE_COMMAND}を実行し、スナップショットを変更と一緒にコミットしてください。`;

describe('同梱しているモードのスナップショット', () => {
  test('ベース以外のモードごとにあり、ほかのフォルダは無い', () => {
    const folders = fs.existsSync(SNAPSHOTS_DIR) ? fs.readdirSync(SNAPSHOTS_DIR).sort() : [];
    assert.deepEqual(folders, listSnapshotModes().sort(), `Run: ${UPDATE_COMMAND}`);
  });

  for (const mode of listSnapshotModes()) {
    test(`${mode} の合成結果がスナップショットと同じ`, () => {
      const differences = findDifferences(buildModeSnapshot(mode), readSnapshotDir(path.join(SNAPSHOTS_DIR, mode)));
      assert.deepEqual(differences, [], mismatch(mode));
    });
  }
});

describe('スナップショットの作り方', () => {
  const packageRoot = makeFixturePackage();

  test('すべてのファイルのハッシュと、ベースと中身が違うファイルの中身を残す', () => {
    const snapshot = buildModeSnapshot('poc', packageRoot);
    const pocFiles = composeFiles('poc', packageRoot);
    assert.equal(snapshot.get(HASHES_FILE)!.toString('utf8'), pocFiles.map((file) => `${sha256(file.content)}  ${file.path}\n`).join(''));
    // パッチを当てた SKILL.md・足した poc-notes.md・置き換えた成果物フローだけ。PoC で使わない skill-b は一覧から消える
    assert.deepEqual([...snapshot.keys()].sort(), [
      `${DIFFERING_FILES_DIR}/claude/skills/skill-a/SKILL.md.snapshot`,
      `${DIFFERING_FILES_DIR}/claude/skills/skill-a/poc-notes.md.snapshot`,
      `${DIFFERING_FILES_DIR}/docs/D0.project-management/artifact-flow.drawio.svg.snapshot`,
      HASHES_FILE,
    ].sort());
    assert.ok(!snapshot.get(HASHES_FILE)!.toString('utf8').includes('skill-b'));
  });

  test('.claude は claude にし、ファイル名の末尾に .snapshot を付ける', () => {
    assert.equal(toSnapshotPath('.claude/skills/x/SKILL.md'), 'claude/skills/x/SKILL.md.snapshot');
    assert.equal(toSnapshotPath('CLAUDE.md'), 'CLAUDE.md.snapshot');
  });

  test('合成に失敗したら、何も書き直さない', () => {
    const broken = makeFixturePackage({ 'module/poc/claude/skills/skill-a/SKILL.md.patch': '<!-- karura:append "## 無い章" -->\n足す\n' });
    const snapshotsDir = makeTempDir();
    fs.mkdirSync(path.join(snapshotsDir, 'poc'));
    fs.writeFileSync(path.join(snapshotsDir, 'poc', HASHES_FILE), '前のスナップショット\n');
    assert.throws(() => writeModeSnapshots(snapshotsDir, broken), ComposeError);
    assert.equal(fs.readFileSync(path.join(snapshotsDir, 'poc', HASHES_FILE), 'utf8'), '前のスナップショット\n');
  });

  test('書き直すと、今のモードの分だけを置き、要らなくなったものは消す', () => {
    const snapshotsDir = makeTempDir();
    fs.mkdirSync(path.join(snapshotsDir, 'removed-mode'));
    writeModeSnapshots(snapshotsDir, packageRoot);
    assert.deepEqual(fs.readdirSync(snapshotsDir), ['poc']);
    assert.deepEqual(findDifferences(buildModeSnapshot('poc', packageRoot), readSnapshotDir(path.join(snapshotsDir, 'poc'))), []);
  });
});
