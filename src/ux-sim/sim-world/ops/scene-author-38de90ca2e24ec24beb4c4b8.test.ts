import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registeredProof } from './scene-author-38de90ca2e24ec24beb4c4b8.js';

const id = 'GOAL-FU-RECOVERY-AA5A00AA9F5ADEAFAD4E-11-PROOF';
const modulePath = 'src/ux-sim/sim-world/supervisors/GOAL-FU-RECOVERY-AA5A00AA9F5ADEAFAD4E-11-PROOF.ts';

async function withPack(yaml: string, check: (root: string) => Promise<void>): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'scene-author-pack-'));
  try {
    mkdirSync(join(root, 'packs', 'supervisors'), { recursive: true });
    writeFileSync(join(root, 'packs', 'supervisors', 'proof.yaml'), yaml);
    await check(root);
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test('real supervisor pack resolves the registered proof module', async () => {
  expect((await registeredProof()).id).toBe(id);
}, 30_000);

test('commented proof strings are not registration', async () => {
  await withPack(`schema: 1\nworld: supervisors\nscenarios:\n  - id: OTHER\n    module: src/ux-sim/sim-world/other.ts\n# id: ${id}\n# module: ${modulePath}\n`, async root => {
    await expect(registeredProof(root)).rejects.toThrow('proof not registered with the expected module');
  });
});

test('invalid pack is rejected even if it contains the proof strings', async () => {
  await withPack(`schema: 2\nworld: supervisors\nscenarios:\n  - id: ${id}\n    module: ${modulePath}\n`, async root => {
    await expect(registeredProof(root)).rejects.toThrow('sim world pack is invalid');
  });
});

test('registration must point at the expected module', async () => {
  await withPack(`schema: 1\nworld: supervisors\nscenarios:\n  - id: ${id}\n    module: src/ux-sim/sim-world/supervisors/other.ts\n`, async root => {
    await expect(registeredProof(root)).rejects.toThrow('proof not registered with the expected module');
  });
});
