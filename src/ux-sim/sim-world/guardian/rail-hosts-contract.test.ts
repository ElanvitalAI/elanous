import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './rail-hosts-scenes.js';

test('rail catch-up rejects an unsafe hostname even when world facts advertise it', () => {
  const root = mkdtempSync(join(tmpdir(), 'rail-hosts-contract-'));
  try {
    const facts = join(root, 'facts');
    writeFileSync(facts, '#!/bin/sh\nprintf \'%s\\n\' \'["-unsafe"]\'\n', { mode: 0o700 });
    const result = spawnSync('python3', [join(import.meta.dir, '../../../../scripts/ops/rail-catchup.py'),
      '--host=-unsafe', '--ssh-wait', '0'], {
      encoding: 'utf8',
      env: { NODE_ENV: 'test', PATH: process.env.PATH, HOME: root, ELANOUS_SEAT_STATE: root, RAIL_FACTS_CLI: facts, ELANOUS_BIN: '/usr/bin/false', RAIL_CATCHUP_NO_NOTIFY: '1' },
    });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('unsafe hostname');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

for (const scene of simWorldScenarios) {
  test(scene.id, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'rail-hosts-scene-'));
    try {
      const events: string[] = [];
      const ctx = { universeRoot, recorder: { event: (kind: string) => events.push(kind) } } as unknown as SimWorldScenarioContext;
      expect(await scene.run(ctx)).toEqual({ ok: true });
      expect(events).toEqual(['rail-hosts.result']);
    } finally {
      rmSync(universeRoot, { recursive: true, force: true });
    }
  });
}
