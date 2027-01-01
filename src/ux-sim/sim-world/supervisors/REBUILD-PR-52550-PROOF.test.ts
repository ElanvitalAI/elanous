import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './REBUILD-PR-52550-PROOF.js';

test('PR #52550 rebuild walks all five scene boundaries', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'rebuild-52550-'));
  const events: string[] = [];
  try {
    const result = await simWorldScenarios[0]!.run({ universeRoot, seed: 1,
      recorder: { event(name: string, data: { id?: string }) { if (name === 'rebuild-scene') events.push(data.id!); } },
    } as never);
    expect(result).toEqual({ ok: true });
    expect(events).toEqual(['GATE-HOSTS-EFFECTIVE-TAGS', 'GOAL-GH-SECONDARY-RATE-LIMIT-1218-PROOF',
      'GOAL-GUARDIAN-MAIL-ALIAS-REPLY-PROOF', 'GOAL-HAND-PR-CHANGED-TSC-RED-PROOF',
      'GOAL-GH-GRAPHQL-QUOTA-TRIAGE-BURST-PROOF']);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 180_000);
