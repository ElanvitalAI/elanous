import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installMdOutputsTemplate } from './scenarios.js';

test('S16 installs after all five authoring checks pass', async () => {
  const root = await mkdtemp(join(tmpdir(), 's16-test-'));
  try {
    const { graphPath, checks } = await installMdOutputsTemplate(root);
    expect(Object.keys(checks)).toEqual(['schema', 'lint', 'cap', 'scope', 'dryRun']);
    expect(Object.values(checks).every(check => check.pass)).toBe(true);
    expect(await Bun.file(graphPath).exists()).toBe(true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
