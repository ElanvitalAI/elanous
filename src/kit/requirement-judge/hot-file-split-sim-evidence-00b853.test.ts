import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

test('sim evidence delegates assessment, scene discovery and receipt handling to separate modules', () => {
  const facade = readFileSync(new URL('./sim-evidence.ts', import.meta.url), 'utf8');
  expect(facade).toMatch(/export \{ assessSimEvidence \} from '\.\/sim-evidence-assessment\.js'/u);
  expect(facade).toMatch(/from '\.\/sim-evidence-scenes\.js'/u);
  expect(facade).toMatch(/from '\.\/sim-evidence-receipts\.js'/u);
});
