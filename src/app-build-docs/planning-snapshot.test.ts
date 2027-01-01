import { expect, test } from 'bun:test';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { planningSnapshot } from './planning-snapshot.js';

test('snapshot refuses a partial set and changes its hash on an edit', async () => {
  const root = await mkdtemp(join(tmpdir(), 'planning-docs-'));
  try {
    expect(await planningSnapshot(root)).toBeUndefined();
    await mkdir(join(root, 'docs'));
    await writeFile(join(root, 'docs/01-requirements.md'), 'first');
    await expect(planningSnapshot(root)).rejects.toThrow('incomplete');
    for (const name of ['00-overview.md', '02-ux.md', '03-frontend.md', '04-backend.md', '05-data.md', '06-cloud.md', '07-deploy.md']) await writeFile(join(root, 'docs', name), '');
    const first = await planningSnapshot(root);
    expect(first?.version).toMatch(/^[a-f0-9]{64}$/u);
    expect(await planningSnapshot(root)).toEqual(first);
    await writeFile(join(root, 'docs/01-requirements.md'), 'second');
    expect((await planningSnapshot(root))?.version).not.toBe(first?.version);
  } finally { await rm(root, { recursive: true, force: true }); }
});
