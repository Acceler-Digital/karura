// 成果物フローの読み取り(cli/src/composition/artifact-flow.ts)のテスト
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { ArtifactFlowError, readArtifactFlowBoxes } from '../../src/composition/artifact-flow.ts';
import { PACKAGE_ROOT } from '../../src/composition/package-info.ts';
import { makeFlowSvg } from '../fixture-package.ts';
import { makeTempDir } from '../helpers.ts';

const namesOf = (svg: string) => readArtifactFlowBoxes(svg).map(({ name }) => name);

// scripts/generate-artifact-list.py(成果物一覧の生成)は、同じ読み方を Python で持つ(仕様書 §5.10・§11.2)。
// 2 つがずれないよう、同じ成果物フローを両方で読み、箱の名前・フェーズ・並びが同じになることを確かめる
const ARTIFACT_LIST_SCRIPT = path.join(PACKAGE_ROOT, 'scripts', 'generate-artifact-list.py');
const PYTHON = ['python3', 'python'].find((command) => spawnSync(command, ['--version']).status === 0);
// スクリプトを読み込み、read_flow の結果を [名前, フェーズの番号] の並びで出す。
// ファイル名にハイフンがあり import できないため、パスから読み込む。日本語は \u の形で出し、OS の文字コードに左右されないようにする
const READ_FLOW_IN_PYTHON = [
  'import importlib.util, json, sys',
  'from pathlib import Path',
  'spec = importlib.util.spec_from_file_location("generate_artifact_list", sys.argv[1])',
  'module = importlib.util.module_from_spec(spec)',
  'sys.modules[spec.name] = module',
  'spec.loader.exec_module(module)',
  'flow = module.read_flow(Path(sys.argv[2]))',
  'print(json.dumps([[box.name, box.phase_num] for box in flow.artifacts]))',
].join('\n');

function readFlowInPython(svgPath: string): [string, number][] {
  const result = spawnSync(PYTHON!, ['-c', READ_FLOW_IN_PYTHON, ARTIFACT_LIST_SCRIPT, svgPath], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

const readFlowInCli = (svg: string) => readArtifactFlowBoxes(svg).map(({ name, phase }): [string, number] => [name, phase]);

describe('成果物フローの読み取り', () => {
  test('圧縮していてもいなくても、同じ箱を読む', () => {
    const boxes = ['ビジネス要件定義書', 'アクター一覧'];
    assert.deepEqual(namesOf(makeFlowSvg(boxes)), boxes);
    assert.deepEqual(namesOf(makeFlowSvg(boxes, { compressed: true })), boxes);
  });

  test('フェーズ枠・枠の外の箱・注記・矢印のラベル・例示用の箱は、成果物にしない', () => {
    const svg = makeFlowSvg([
      '成果物',
      { label: 'フェーズ見出し', x: 2000, y: 2000 },
      { label: '注記', style: 'text;fillColor=none;strokeColor=none;' },
      { label: '矢印のラベル', style: 'edgeLabel;html=1;' },
      'ドメインA仕様書',
    ]);
    assert.deepEqual(namesOf(svg), ['成果物']);
  });

  test('名前は、HTML のタグと改行を取り除き、先頭か末尾の 8 文字以上の括弧書きを外す', () => {
    const svg = makeFlowSvg([
      '<div>ユース<br>ケース一覧</div>',
      '機能一覧(機能を網羅した一覧の表)',
      '画面一覧(SCR)',
      '(全フェーズを横断して管理する)課題管理表',
      'A&nbsp;B',
    ]);
    assert.deepEqual(namesOf(svg), ['ユースケース一覧', '機能一覧', '画面一覧(SCR)', '課題管理表', 'A B']);
  });

  test('UserObject で包まれた箱も読む', () => {
    assert.deepEqual(namesOf(makeFlowSvg([{ label: '成果物', userObject: true }])), ['成果物']);
  });

  test('フェーズの番号・左端・上端の順に並べる', () => {
    const svg = makeFlowSvg([
      { label: '右', x: 500, y: 100 },
      { label: '左下', x: 100, y: 300 },
      { label: '左上', x: 100, y: 100 },
    ]);
    assert.deepEqual(namesOf(svg), ['左上', '左下', '右']);
    assert.ok(readArtifactFlowBoxes(svg).every(({ phase }) => phase === 1));
  });

  test('draw.io のデータやフェーズ枠が無ければ、読めないとして止める', () => {
    assert.throws(() => readArtifactFlowBoxes('<svg></svg>'), ArtifactFlowError);
    assert.throws(() => readArtifactFlowBoxes(makeFlowSvg(['成果物'], { frames: false })), /No phase frames/);
  });
});

describe('成果物一覧の生成(scripts/generate-artifact-list.py)と同じ読み方', { skip: PYTHON === undefined ? 'Python が無い' : false }, () => {
  test('実際の成果物フローを、同じ箱・同じ並びで読む', () => {
    const svgPath = path.join(PACKAGE_ROOT, 'docs', 'D0.project-management', 'artifact-flow.drawio.svg');
    const boxes = readFlowInCli(fs.readFileSync(svgPath, 'utf8'));
    assert.ok(boxes.length > 0);
    assert.deepEqual(boxes, readFlowInPython(svgPath));
  });

  test('成果物にしない箱・名前の整え方・並びが、圧縮した図でも同じになる', () => {
    const svg = makeFlowSvg(
      [
        { label: '右', x: 500, y: 100 },
        { label: '左下', x: 100, y: 300 },
        { label: '<div>ユース<br>ケース一覧</div>', x: 100, y: 100 },
        { label: '機能一覧(機能を網羅した一覧の表)', x: 300, y: 100 },
        { label: '(全フェーズを横断して管理する)課題管理表', x: 300, y: 300 },
        { label: 'A&nbsp;B', x: 700, y: 100 },
        { label: '包まれた箱', x: 700, y: 300, userObject: true },
        { label: 'フェーズ見出し', x: 2000, y: 2000 },
        { label: '注記', style: 'text;fillColor=none;strokeColor=none;' },
        { label: '矢印のラベル', style: 'edgeLabel;html=1;' },
        'ドメインA仕様書',
      ],
      { compressed: true },
    );
    const svgPath = path.join(makeTempDir(), 'artifact-flow.drawio.svg');
    fs.writeFileSync(svgPath, svg);
    assert.deepEqual(readFlowInCli(svg), readFlowInPython(svgPath));
  });
});
