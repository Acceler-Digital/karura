// karura init がどのファイルをどう書くか(cli/src/init/)のテスト。
// 出力は端末でないため、利用者に尋ねる動きやロゴの表示は cli.test.ts で確かめる
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { composeFiles } from '../../src/composition/compose.ts';
import { loadModes } from '../../src/composition/mode-list.ts';
import { PACKAGE_ROOT, VERSION } from '../../src/composition/package-info.ts';
import { toKaruraCopyPath } from '../../src/target-project/karura-copy.ts';
import { MANIFEST_FILE, sha256 } from '../../src/target-project/manifest.ts';
import { SETTINGS_FILE, addMissing } from '../../src/target-project/settings-merge.ts';
import {
  OWN_CLAUDE_MD,
  PYTHON,
  assertExitCode,
  exists,
  homeEnv,
  isKaruraFile,
  makeProject,
  makeTempDir,
  readFile,
  readJson,
  readText,
  runKarura,
  runKaruraWith,
  skipOnWindows,
  skipOnWindowsOrRoot,
} from '../helpers.ts';

// 既定のモードで導入先に書くファイルのパス
const COMPOSED_FILES = composeFiles(loadModes().default);
const FILES_TO_COPY = COMPOSED_FILES.map((file) => file.path);
const KARURA_SETTINGS = readJson(PACKAGE_ROOT, SETTINGS_FILE);
const IMPORTANT_TEXT = '大事なファイル\n';

// 導入先 project の隣に、導入先の外のファイル important.txt を置く
function makeProjectNextToImportantFile() {
  const root = makeTempDir();
  const dir = path.join(root, 'project');
  const outsideFile = path.join(root, 'important.txt');
  fs.mkdirSync(dir);
  fs.writeFileSync(outsideFile, IMPORTANT_TEXT);
  return { root, dir, outsideFile };
}

describe('導入', () => {
  test('コピー対象に必要なファイルが含まれる', () => {
    for (const expected of [
      'CLAUDE.md',
      SETTINGS_FILE,
      '.claude/skills/d1-business-requirement-document/SKILL.md',
      'scripts/find-unresolved-markers.py',
      'docs/D0.project-management/artifact-flow.drawio.svg',
    ]) {
      assert.ok(FILES_TO_COPY.includes(expected), expected);
    }
    assert.ok(FILES_TO_COPY.every((file) => !file.startsWith('cli/')), 'CLI 自身はコピーしない');
  });

  test('空のディレクトリに全ファイルを作成し、導入記録を書く', () => {
    const dir = makeTempDir();
    assertExitCode(runKarura('init', dir), 0);

    const manifest = readJson(dir, MANIFEST_FILE);
    assert.equal(manifest.karuraVersion, VERSION);
    assert.deepEqual(Object.keys(manifest.files), FILES_TO_COPY);
    for (const { path: file, content } of COMPOSED_FILES) {
      assert.ok(readFile(dir, file).equals(content), file);
      assert.equal(manifest.files[file], sha256(content), file);
    }
    if (process.platform !== 'win32') {
      assert.ok(fs.statSync(path.join(dir, 'scripts/find-unresolved-markers.py')).mode & 0o100);
    }
  });

  test('導入先で、docs/ に残っている未確定のマーカーを見つけられる', { skip: PYTHON === undefined && 'Python が無い' }, () => {
    const dir = makeProject({ 'docs/設計/a.md': '# {{案件名}}と{{顧客名}}\n\n納期は5日【要確認】\n' });
    assertExitCode(runKarura('init', dir), 0);
    const result = spawnSync(PYTHON!, [path.join(dir, 'scripts/find-unresolved-markers.py')], { encoding: 'utf8' });
    assertExitCode(result, 0);
    assert.match(result.stdout, /プレースホルダのあるファイル ──\r?\n {4}docs\/設計\/a\.md \(2件\): 1行目/);
    assert.match(result.stdout, /要確認マーカーのあるファイル ──\r?\n {4}docs\/設計\/a\.md \(1件\): 3行目/);
  });

  test('存在しないディレクトリを指定すると作成する', () => {
    const dir = path.join(makeTempDir(), 'new', 'project');
    assertExitCode(runKarura('init', dir), 0);
    assert.ok(exists(dir, 'CLAUDE.md'));
  });

  test('--dry-run は何も書き込まない', () => {
    const dir = makeTempDir();
    const result = runKarura('init', dir, '--dry-run');
    assertExitCode(result, 0);
    assert.match(result.stdout, /create +CLAUDE\.md/);
    assert.match(result.stdout, /Dry run: nothing was written/);
    assert.deepEqual(fs.readdirSync(dir), []);
  });

  test('上書きしたスクリプトの実行権限は、読める人にだけ付ける', skipOnWindows, () => {
    const dir = makeProject({ 'scripts/find-unresolved-markers.py': 'echo old\n' });
    fs.chmodSync(path.join(dir, 'scripts/find-unresolved-markers.py'), 0o600);
    assertExitCode(runKarura('init', dir, '--force'), 0);
    assert.equal(fs.statSync(path.join(dir, 'scripts/find-unresolved-markers.py')).mode & 0o777, 0o700);
  });

  test('ホームフォルダには導入しない', () => {
    const homeDir = makeTempDir();
    const env = homeEnv(homeDir);
    // 引数で指定したとき・カレントディレクトリがホームフォルダのとき
    for (const result of [runKaruraWith({ env }, 'init', homeDir), runKaruraWith({ env, cwd: homeDir }, 'init')]) {
      assertExitCode(result, 1);
      assert.match(result.stderr, /cannot be installed into your home directory/);
    }
    assert.deepEqual(fs.readdirSync(homeDir), []);
  });
});

describe('内容の違う既存のファイル', () => {
  test('あると、何も書き込まずに終了コード 1 で止まる', () => {
    const dir = makeProject({ 'CLAUDE.md': OWN_CLAUDE_MD });
    const result = runKarura('init', dir);
    assertExitCode(result, 1);
    assert.match(result.stderr, /CLAUDE\.md \(differs from the existing file\)/);
    assert.match(result.stderr, /run again with --force/);
    assert.equal(readText(dir, 'CLAUDE.md'), OWN_CLAUDE_MD);
    assert.deepEqual(fs.readdirSync(dir), ['CLAUDE.md']);
  });

  test('--dry-run でもあれば、終了コード 1 を返す', () => {
    const result = runKarura('init', makeProject({ 'CLAUDE.md': OWN_CLAUDE_MD }), '--dry-run');
    assertExitCode(result, 1);
    assert.match(result.stdout, /conflict +CLAUDE\.md/);
  });

  test('--force を付けると上書きする', () => {
    const dir = makeProject({ 'CLAUDE.md': OWN_CLAUDE_MD });
    const result = runKarura('init', dir, '--force');
    assertExitCode(result, 0);
    assert.match(result.stdout, /overwritten +CLAUDE\.md/);
    assert.ok(isKaruraFile(dir, 'CLAUDE.md'));
  });

  test('残すときに KARURA の版を置く名前は、拡張子の前に .karura を入れる', () => {
    assert.equal(toKaruraCopyPath('CLAUDE.md'), 'CLAUDE.karura.md');
    assert.equal(toKaruraCopyPath('.claude/skills/d1-actor-list/SKILL.md'), '.claude/skills/d1-actor-list/SKILL.karura.md');
    assert.equal(toKaruraCopyPath('scripts/find-unresolved-markers.py'), 'scripts/find-unresolved-markers.karura.py');
    assert.equal(toKaruraCopyPath('.gitignore'), '.gitignore.karura');
  });
});

describe('書き込めない場所があると、--force を付けても止まる', () => {
  test('ファイルの位置にディレクトリがある', () => {
    const dir = makeTempDir();
    fs.mkdirSync(path.join(dir, 'CLAUDE.md'));
    const result = runKarura('init', dir, '--force');
    assertExitCode(result, 1);
    assert.match(result.stderr, /CLAUDE\.md \(not a regular file\)/);
    assert.match(result.stderr, /cannot be written even with --force/);
  });

  test('シンボリックリンクのファイルは、たどらない', skipOnWindows, () => {
    const { dir, outsideFile } = makeProjectNextToImportantFile();
    fs.mkdirSync(path.join(dir, '.karura'));
    fs.symlinkSync(outsideFile, path.join(dir, MANIFEST_FILE));
    for (const extraArgs of [[], ['--force']]) {
      const result = runKarura('init', dir, ...extraArgs);
      assertExitCode(result, 1);
      assert.match(result.stderr, /\.karura\/manifest\.json \(\.karura\/manifest\.json is a symbolic link\)/);
    }
    assert.equal(fs.readFileSync(outsideFile, 'utf8'), IMPORTANT_TEXT);
    assert.deepEqual(fs.readdirSync(dir), ['.karura']);
  });

  test('シンボリックリンクのフォルダは、たどらない', skipOnWindows, () => {
    const { root, dir } = makeProjectNextToImportantFile();
    const outsideDir = path.join(root, 'outside');
    fs.mkdirSync(outsideDir);
    fs.symlinkSync(outsideDir, path.join(dir, 'scripts'));
    const result = runKarura('init', dir);
    assertExitCode(result, 1);
    assert.match(result.stderr, /scripts\/find-unresolved-markers\.py \(scripts is a symbolic link\)/);
    assert.deepEqual(fs.readdirSync(outsideDir), []);
    assert.deepEqual(fs.readdirSync(dir), ['scripts']);
  });

  test('導入記録の位置にフォルダがあれば、導入記録として読まない', () => {
    const dir = makeTempDir();
    fs.mkdirSync(path.join(dir, MANIFEST_FILE), { recursive: true });
    const result = runKarura('init', dir, '--force');
    assertExitCode(result, 1);
    assert.match(result.stderr, /\.karura\/manifest\.json \(not a regular file\)/);
    assert.deepEqual(fs.readdirSync(dir), ['.karura']);
  });

  test('ハードリンクのファイルには、書き込まない', () => {
    const { dir, outsideFile } = makeProjectNextToImportantFile();
    fs.linkSync(outsideFile, path.join(dir, 'CLAUDE.md'));
    const result = runKarura('init', dir, '--force');
    assertExitCode(result, 1);
    assert.match(result.stderr, /CLAUDE\.md \(hard-linked to another file\)/);
    assert.equal(fs.readFileSync(outsideFile, 'utf8'), IMPORTANT_TEXT);
  });

  test('途中のパスにファイルがある', () => {
    const dir = makeProject({ scripts: 'not a directory\n' });
    const result = runKarura('init', dir, '--force');
    assertExitCode(result, 1);
    assert.match(result.stderr, /scripts\/find-unresolved-markers\.py \(scripts is not a directory\)/);
    assert.deepEqual(fs.readdirSync(dir), ['scripts']);
  });

  test('書き込む権限のないフォルダがある', skipOnWindowsOrRoot, () => {
    const dir = makeTempDir();
    const readOnlyDir = path.join(dir, 'scripts');
    fs.mkdirSync(readOnlyDir, { mode: 0o555 });
    try {
      const result = runKarura('init', dir);
      assertExitCode(result, 1);
      assert.match(result.stderr, /scripts\/find-unresolved-markers\.py \(no write permission for scripts\)/);
      assert.deepEqual(fs.readdirSync(dir), ['scripts']);
    } finally {
      fs.chmodSync(readOnlyDir, 0o755);
    }
  });
});

describe('既存の settings.json', () => {
  const readSettings = (dir: string) => readJson(dir, SETTINGS_FILE);

  test('addMissing は既存の値を残し、足りないキーと配列の要素だけを足す', () => {
    const userHook = { matcher: 'Bash', hooks: [{ type: 'command', command: 'echo user' }] };
    const karuraHook = { matcher: 'Write', hooks: [{ type: 'command', command: 'echo karura' }] };
    const existing = { model: 'opus', permissions: { allow: ['A'], deny: ['X'] }, hooks: { PostToolUse: [userHook] } };
    const additions = {
      model: 'sonnet',
      permissions: { allow: ['A', 'B'] },
      hooks: { PostToolUse: [karuraHook], Stop: [karuraHook] },
    };
    assert.deepEqual(addMissing(existing, additions), {
      model: 'opus',
      permissions: { allow: ['A', 'B'], deny: ['X'] },
      hooks: { PostToolUse: [userHook, karuraHook], Stop: [karuraHook] },
    });
  });

  test('導入先の設定を残したまま、KARURA の設定を足す', () => {
    const existingSettings = { model: 'opus', permissions: { deny: ['Bash(rm:*)'] } };
    const dir = makeProject({ [SETTINGS_FILE]: JSON.stringify(existingSettings) });
    const result = runKarura('init', dir);
    assertExitCode(result, 0);
    assert.match(result.stdout, /merged +\.claude\/settings\.json/);
    assert.deepEqual(readSettings(dir), addMissing(existingSettings, KARURA_SETTINGS));
  });

  test('KARURA の設定をすでに含むなら、書き換えない', () => {
    const existingText = `${JSON.stringify({ ...KARURA_SETTINGS, model: 'opus' })}\n`;
    const dir = makeProject({ [SETTINGS_FILE]: existingText });
    assertExitCode(runKarura('init', dir), 0);
    assert.equal(readText(dir, SETTINGS_FILE), existingText);
  });

  test('JSON として読めないなら、--force を付けても上書きしない', () => {
    const dir = makeProject({ [SETTINGS_FILE]: '{ invalid' });
    for (const extraArgs of [[], ['--force']]) {
      const result = runKarura('init', dir, ...extraArgs);
      assertExitCode(result, 1);
      assert.match(result.stderr, /settings\.json \(not valid JSON\)/);
    }
    assert.equal(readText(dir, SETTINGS_FILE), '{ invalid');
  });

  test('先頭に BOM があっても、読んで統合する', () => {
    const existingSettings = { permissions: { deny: ['Bash(rm:*)'] } };
    const dir = makeProject({ [SETTINGS_FILE]: `﻿${JSON.stringify(existingSettings)}` });
    assertExitCode(runKarura('init', dir), 0);
    assert.deepEqual(readSettings(dir), addMissing(existingSettings, KARURA_SETTINGS));
  });
});
