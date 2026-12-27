// Small repositories run the real required-scene CLI and its real policy parser.
import { chmodSync, cpSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export function requiredSceneFixture(root: string, put: (path: string, text: string) => void, paths = ['unused/']): void {
  for (const name of ['path-required-scenes.ts', 'always-ratchets.ts']) {
    put(`scripts/ratchets/${name}`, readFileSync(new URL(`../../../scripts/ratchets/${name}`, import.meta.url), 'utf8'));
  }
  put('graphs/policies/path-required-scenes.yaml', JSON.stringify({ schema: 1, rules: [{ id: 'required', paths, scenes: ['src/required.test.ts'] }] }));
  put('src/required.test.ts', "import { expect, test } from 'bun:test';\ntest('required scene', () => expect(true).toBe(true));\n");
  cpSync(resolve(import.meta.dir, '../../../node_modules/yaml'), `${root}/node_modules/yaml`, { recursive: true, dereference: true });
  // Package stores can be read-only; the copied fixture must still be removable.
  const makeDirectoriesWritable = (dir: string): void => {
    chmodSync(dir, 0o755);
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) makeDirectoriesWritable(join(dir, entry.name));
    }
  };
  makeDirectoriesWritable(`${root}/node_modules/yaml`);
}
