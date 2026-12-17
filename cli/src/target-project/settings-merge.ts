// KARURA の .claude/settings.json を、導入先の既存の settings.json に足す。init と mode-change の両方が使う
import { isDeepStrictEqual } from 'node:util';
import { isPlainObject, parseJsonText, toJsonBuffer } from '../json-text.ts';

// 既存があれば上書きせず、足りない設定だけを足す
export const SETTINGS_FILE = '.claude/settings.json';

/** existing の値を残したまま、additions にしかないキーと配列の要素だけを足す。値が食い違うときは existing を優先する */
export function addMissing(existing: unknown, additions: unknown): unknown {
  if (Array.isArray(existing) && Array.isArray(additions)) {
    const merged: unknown[] = [...existing];
    for (const item of additions) {
      const alreadyIncluded = merged.some((current) => isDeepStrictEqual(current, item));
      if (!alreadyIncluded) merged.push(item);
    }
    return merged;
  }
  if (isPlainObject(existing) && isPlainObject(additions)) {
    const merged = { ...existing };
    for (const [key, value] of Object.entries(additions)) {
      merged[key] = Object.hasOwn(existing, key) ? addMissing(existing[key], value) : value;
    }
    return merged;
  }
  // 値どうし、または型が食い違う場合は、既存の値を優先する
  return existing;
}

/**
 * KARURA の settings.json を、既存の settings.json に足す。足すものがなければ skip を返す。
 * 既存が JSON として読めなければ null を返す
 */
export function mergeSettings(karuraContent: Buffer, existingContent: Buffer): { action: 'merge' | 'skip'; content: Buffer } | null {
  let existingSettings: unknown;
  try {
    existingSettings = parseJsonText(existingContent.toString('utf8'));
  } catch {
    return null;
  }
  const karuraSettings: unknown = JSON.parse(karuraContent.toString('utf8'));
  const mergedSettings = addMissing(existingSettings, karuraSettings);
  if (isDeepStrictEqual(mergedSettings, existingSettings)) return { action: 'skip', content: existingContent };
  return { action: 'merge', content: toJsonBuffer(mergedSettings) };
}
