// 導入先に入れる .gitattributes のテスト(仕様書 §4.7)。
// .gitattributes はほかの Karura のファイルと同じく同梱して導入する。ここでは、Git が改行を意図どおりにそろえるかを確かめる
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { describe, test } from 'node:test';
import { PACKAGE_ROOT } from '../../src/composition/package-info.ts';
import { MANIFEST_FILE } from '../../src/target-project/manifest.ts';
import { assertExitCode, makeTempDir, readFile, readJson, runKarura, writeFile } from '../helpers.ts';

const hasGit = spawnSync('git', ['--version']).status === 0;

describe('導入先の .gitattributes', () => {
  test('同梱した .gitattributes を、ほかの Karura のファイルと同じく導入し、導入記録に載せる', () => {
    const dir = makeTempDir();
    assertExitCode(runKarura('init', dir, '--mode', 'large'), 0);
    assert.ok(readFile(dir, '.gitattributes').equals(readFile(PACKAGE_ROOT, '.gitattributes')));
    assert.ok(Object.hasOwn(readJson(dir, MANIFEST_FILE).files, '.gitattributes'));
  });

  test('Git は、テキストファイルを LF に、バッチファイルを CRLF にそろえるとみなす', { skip: !hasGit }, () => {
    const dir = makeTempDir();
    assertExitCode(runKarura('init', dir, '--mode', 'large'), 0);
    writeFile(dir, 'docs/own.md', '# 利用者のファイル\n');
    assert.equal(spawnSync('git', ['init', '-q'], { cwd: dir }).status, 0);
    const lfPaths = ['CLAUDE.md', 'CLAUDE.karura.md', '.claude/skills/x/SKILL.md', '.karura/manifest.json', 'scripts/find-unresolved-markers.py', 'docs/own.md'];
    const crlfPaths = ['scripts/run.bat', 'scripts/run.cmd'];
    const result = spawnSync('git', ['check-attr', 'eol', '--', ...lfPaths, ...crlfPaths], { cwd: dir, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(result.stdout.trimEnd().split('\n'), [
      ...lfPaths.map((filePath) => `${filePath}: eol: lf`),
      ...crlfPaths.map((filePath) => `${filePath}: eol: crlf`),
    ]);
  });
});
