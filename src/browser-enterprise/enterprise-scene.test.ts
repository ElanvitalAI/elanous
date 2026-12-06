import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runEnterpriseScene } from '../ux-sim/sim-world/desktop/browser-enterprise.js';
import { evaluateSite } from './policy.js';

test('an administrator denial returns a refusal card for the agent', () => {
  const result = evaluateSite({
    defaultDecision: 'allow',
    sites: { 'https://restricted.example': 'deny' },
  }, 'https://restricted.example/private?token=synthetic');
  expect(result).toEqual({
    status: 'refused',
    origin: 'https://restricted.example',
    card: {
      kind: 'browser-site-policy',
      title: 'Site blocked by your administrator',
      detail: 'https://restricted.example',
    },
  });
});

test('enterprise workspace applies admin settings before running member browser actions', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'browser-enterprise-'));
  try {
    const events: string[] = [];
    const outcome = await runEnterpriseScene({
      universeRoot: directory,
      recorder: { event: (name: string) => { events.push(name); } },
    });
    expect(outcome).toEqual({ ok: true });
    expect(events).toHaveLength(10);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
