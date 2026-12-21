import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stageMacUpdate } from './desktop-build-node.js';

export function stageSyntheticMacUpdate(output: string, assetsDir: string, version: string) {
  const zip = join(output, `Elanous-${version}-arm64-mac.zip`);
  writeFileSync(zip, `archive for ${version}`);
  writeFileSync(zip + '.blockmap', `blockmap for ${version}`);
  return stageMacUpdate(output, assetsDir, version);
}
