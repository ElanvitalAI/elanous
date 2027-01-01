import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseBrainDoorPolicy } from '../../../kit/brain-door/policy.js';
import { simWorldScenarios } from './repair-body-effort.js';

test('a repair body asks for the policy effort, a chosen one wins, others are asked as before', async () => {
  const root = mkdtempSync(join(tmpdir(), 'body-effort-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot: root, recorder: { event: () => {} } } as never)).toEqual({ ok: true });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a row with an unknown effort is named, not used', () => {
  const r = parseBrainDoorPolicy('version: 1\nroles:\n  implement: { order: glm, model_effort: { glm: hard } }\n');
  expect(r.errors.filter(e => e.includes('model_effort'))).toEqual(['brain-door.yaml: roles.implement.model_effort: a map of route id to low | medium | high | xhigh']);
});
