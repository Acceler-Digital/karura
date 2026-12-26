// パッケージ(npm で配る KARURA 一式)の置き場所と、package.json の情報
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// このファイル(cli/src/composition/package-info.ts。ビルド後は cli/dist/composition/package-info.js)の 3 つ上がパッケージ直下
export const PACKAGE_ROOT = fileURLToPath(new URL('../../..', import.meta.url));

interface PackageJson {
  name: string;
  version: string;
  files: string[];
}
export const readPackageJson = (packageRoot: string): PackageJson =>
  JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8'));
const PACKAGE_JSON = readPackageJson(PACKAGE_ROOT);
export const PACKAGE_NAME = PACKAGE_JSON.name;
export const VERSION = PACKAGE_JSON.version;
