// 成果物フロー(draw.io 形式の SVG)から、成果物の箱を読み取る。
// 読み方は scripts/generate-artifact-list.py と同じにする(仕様書 §5.10)。
// Node には XML を読む機能がなく、依存パッケージも足さない方針のため、mxGraphModel の要素と属性だけを読む処理を自前で持つ
import zlib from 'node:zlib';

/** 成果物フローの成果物の箱 */
export interface ArtifactFlowBox {
  /** 箱の名前。ラベルから HTML のタグと改行を取り除き、注記の括弧書きを外したもの */
  name: string;
  /** 箱の中心が入るフェーズ枠のうち、最も小さいものの D<数字> の数字 */
  phase: number;
  x: number;
  y: number;
}

/** 成果物フローを読めないとき(draw.io のデータがない、フェーズ枠がない 等) */
export class ArtifactFlowError extends Error {}

const PHASE_LABEL = /^D(\d+)/;
// 図の中で「1 ドメイン 1 冊」を示すための例示用の箱。成果物としては数えない
const EXAMPLE_NAME = /^ドメイン[A-Z]仕様書$/;
// 名前の先頭か末尾にある、この文字数以上の括弧書きは注記とみなす
const NOTE_MIN_LENGTH = 8;

interface XmlElement {
  name: string;
  attributes: Record<string, string>;
  children: XmlElement[];
  text: string;
}

const NAMED_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

// 文字参照(&amp; &#39; &#x27; 等)を戻す。知らない名前の参照はそのまま残す
function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (reference, body: string) => {
    if (body[0] === '#') {
      const codePoint = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isNaN(codePoint) ? reference : String.fromCodePoint(codePoint);
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? reference;
  });
}

/** XML を要素の木にする。宣言・コメント・処理命令は読み飛ばす。最上位の要素を返す */
function parseXml(xml: string): XmlElement {
  const root: XmlElement = { name: '', attributes: {}, children: [], text: '' };
  const stack: XmlElement[] = [root];
  const tag = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[([\s\S]*?)\]\]>|<!DOCTYPE[^>]*>|<\/([^\s>]+)\s*>|<([^\s/>]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/g;
  let position = 0;
  for (const match of xml.matchAll(tag)) {
    const current = stack[stack.length - 1]!;
    current.text += decodeEntities(xml.slice(position, match.index));
    position = match.index + match[0].length;
    const [, cdata, closingName, openingName, attributeText = '', selfClosing] = match;
    if (cdata !== undefined) {
      current.text += cdata;
    } else if (closingName !== undefined) {
      if (current.name !== closingName) throw new ArtifactFlowError(`The draw.io data is not valid XML (</${closingName}> is in an unexpected place)`);
      stack.pop();
    } else if (openingName !== undefined) {
      const attributes: Record<string, string> = {};
      for (const [, key, doubleQuoted, singleQuoted] of attributeText.matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
        attributes[key!] = decodeEntities(doubleQuoted ?? singleQuoted ?? '');
      }
      const element: XmlElement = { name: openingName, attributes, children: [], text: '' };
      current.children.push(element);
      if (!selfClosing) stack.push(element);
    }
  }
  if (stack.length !== 1) throw new ArtifactFlowError(`The draw.io data is not valid XML (<${stack[stack.length - 1]!.name}> is not closed)`);
  const [top] = root.children;
  if (!top) throw new ArtifactFlowError('The draw.io data is empty');
  return top;
}

const childNamed = (element: XmlElement, name: string) => element.children.find((child) => child.name === name);

/** SVG の content 属性から、draw.io の mxGraphModel を取り出す。圧縮されていれば展開する */
function readGraphModel(svg: string): XmlElement {
  const content = /\scontent="([^"]*)"/.exec(svg)?.[1];
  if (content === undefined) throw new ArtifactFlowError('The draw.io data (the content attribute) was not found');
  const mxfile = parseXml(decodeEntities(content));
  const diagram = mxfile.name === 'diagram' ? mxfile : childNamed(mxfile, 'diagram');
  if (!diagram) throw new ArtifactFlowError('The draw.io data has no diagram');
  const model = childNamed(diagram, 'mxGraphModel');
  if (model) return model;
  try {
    const inflated = zlib.inflateRawSync(Buffer.from(diagram.text.trim(), 'base64')).toString('utf8');
    return parseXml(decodeURIComponent(inflated));
  } catch (error) {
    if (error instanceof ArtifactFlowError) throw error;
    throw new ArtifactFlowError('Cannot read the compressed draw.io data');
  }
}

interface Cell {
  value: string;
  style: string;
  vertex: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
}

// mxCell(UserObject・object で包まれたものを含む)を読む
function readCells(model: XmlElement): Cell[] {
  const root = childNamed(model, 'root');
  if (!root) return [];
  const cells: Cell[] = [];
  for (const element of root.children) {
    let cell: XmlElement | undefined;
    let value: string | undefined;
    if (element.name === 'mxCell') {
      cell = element;
      value = element.attributes.value;
    } else if (element.name === 'UserObject' || element.name === 'object') {
      cell = childNamed(element, 'mxCell');
      value = element.attributes.label;
    }
    if (!cell) continue;
    const geometry = childNamed(cell, 'mxGeometry')?.attributes ?? {};
    const numberOf = (key: string) => Number(geometry[key] ?? 0) || 0;
    cells.push({
      value: value ?? '',
      style: cell.attributes.style ?? '',
      vertex: cell.attributes.vertex === '1',
      x: numberOf('x'),
      y: numberOf('y'),
      width: numberOf('width'),
      height: numberOf('height'),
    });
  }
  return cells;
}

/** ラベル(HTML の断片)を文字列にする。改行や div の区切りは詰める(日本語の語中で切れているため) */
function toLabelText(label: string): string {
  let text = label.replace(/<br\s*\/?>/gi, '');
  text = text.replace(/<[^>]*>/g, '');
  text = decodeEntities(text).replaceAll(' ', ' ');
  text = text.replace(/\s*\n\s*/g, '');
  return text.replace(/\s+/g, ' ').trim();
}

const lengthOf = (text: string) => [...text].length;

/** 名前の先頭か末尾にある、長い括弧書き(注記)を外す */
function stripNote(text: string): string {
  const trailing = /^(.+?)\s*[（(]([^()（）]+)[）)]\s*$/u.exec(text);
  if (trailing && lengthOf(trailing[2]!) >= NOTE_MIN_LENGTH) return trailing[1]!.trim();
  const leading = /^[（(]([^()（）]+)[）)]\s*(.+)$/u.exec(text);
  if (leading && lengthOf(leading[1]!) >= NOTE_MIN_LENGTH) return leading[2]!.trim();
  return text;
}

interface Box extends Cell {
  text: string;
}

const centerOf = (box: Box) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
const areaOf = (box: Box) => box.width * box.height;
const contains = (frame: Box, point: { x: number; y: number }) =>
  frame.x <= point.x && point.x <= frame.x + frame.width && frame.y <= point.y && point.y <= frame.y + frame.height;
const isNote = (box: Box) => box.style.includes('fillColor=none') && box.style.includes('strokeColor=none');

/**
 * 成果物フローの SVG から、成果物の箱を読む。並びは、フェーズの番号・箱の左端・箱の上端の順。
 * 読めないときは ArtifactFlowError を投げる。
 */
export function readArtifactFlowBoxes(svg: string): ArtifactFlowBox[] {
  const boxes: Box[] = [];
  for (const cell of readCells(readGraphModel(svg))) {
    const text = toLabelText(cell.value);
    if (cell.vertex && text && !cell.style.includes('edgeLabel')) boxes.push({ ...cell, text });
  }
  const frames = boxes.filter((box) => PHASE_LABEL.test(box.text));
  if (frames.length === 0) throw new ArtifactFlowError('No phase frames (boxes named "D<number>") were found');

  const artifacts: ArtifactFlowBox[] = [];
  for (const box of boxes) {
    if (frames.includes(box) || isNote(box)) continue;
    const center = centerOf(box);
    // フェーズ見出しなど、どのフェーズ枠にも入らない箱は成果物ではない
    const frame = frames
      .filter((candidate) => contains(candidate, center))
      .reduce<Box | undefined>((smallest, candidate) => (smallest && areaOf(smallest) <= areaOf(candidate) ? smallest : candidate), undefined);
    if (!frame) continue;
    const name = stripNote(box.text);
    if (EXAMPLE_NAME.test(name)) continue;
    artifacts.push({ name, phase: Number(PHASE_LABEL.exec(frame.text)![1]), x: box.x, y: box.y });
  }
  return artifacts.sort((a, b) => a.phase - b.phase || a.x - b.x || a.y - b.y);
}
