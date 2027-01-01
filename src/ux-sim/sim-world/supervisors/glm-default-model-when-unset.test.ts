import { GLM_MODEL } from '../../../kit/resource-facts/glm-model.js';
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './glm-default-model-when-unset.js';

test('GLM scene resolves and sends the independently expected model', async () => {
  const root = mkdtempSync(join(tmpdir(), 'glm-scene-'));
  const events: Array<{ name: string; data: any }> = [];
  try {
    const result = await simWorldScenarios[0]!.run({
      universeRoot: root,
      recorder: { event: (name: string, data: unknown) => events.push({ name, data }) },
    } as never);
    expect(result).toEqual({ ok: true });
    expect(events.find(e => e.name === 'glm-default-model.without-key')?.data).toEqual({ provider: 'glm', model: GLM_MODEL, auth: 'none' });
    expect(events.find(e => e.name === 'glm-default-model.with-key')?.data).toEqual({
      provider: 'glm', model: GLM_MODEL, reply: 'glm-one-turn-ok', requestCount: 1,
      requestUrl: 'https://api.z.ai/api/coding/paas/v4/chat/completions', requestModel: GLM_MODEL,
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a saved GLM stays, a picture goes to a GLM that sees it, a full plan pays for the same model under the cap', async () => {
  const root = mkdtempSync(join(tmpdir(), 'glm-scene-'));
  try {
    expect(await simWorldScenarios[1]!.run({ universeRoot: root, recorder: { event: () => {} } } as never)).toEqual({ ok: true });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
