import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('member cloud vault scene records device recipients and the missing UI journey', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'member-vault-scene-'));
  try {
    for (const seed of [1, 2, 3]) {
      const summary = await runSimWorlds({ worldId: 'nexus', only: 'MEMBER-CLOUD-VAULT-FREE',
        stateRoot, runId: `member-vault-${seed}`, seed, engine: 'legacy',
        expectBaseFile: 'src/ux-sim/worlds/expect/nexus/member-cloud-vault-free.json', isolate: 'inline' });
      expect(summary.scenarios.map(row => [row.verdict, row.diffFirstLine]))
        .toEqual([['xfail', 'consent and recovery screens are unmeasured']]);
      const events = readFileSync(join(summary.scenarios[0]!.dir, 'events.jsonl'), 'utf8')
        .trim().split('\n').map(line => JSON.parse(line));
      expect(events.filter(event => event.kind === 'member-vault.device-loss')).toMatchObject([
        { data: { initial: 'approved', replacement: 'pending' } },
      ]);
      expect(events.filter(event => event.kind === 'member-vault.quota')).toMatchObject([
        { data: { withinBytes: true, withinGenerations: true } },
      ]);
      expect(events.filter(event => event.kind === 'member-vault.export-delete')).toMatchObject([
        { data: { created: 201, crossTenant: 404, recovered: true, deleted: true } },
      ]);
      expect(events.filter(event => event.kind === 'member-vault.in-flight')).toMatchObject([
        { data: { status: 401, stored: false } },
      ]);
      expect(events.filter(event => event.kind === 'member-vault.cli-session')).toMatchObject([
        { data: { before: 'absent', after: 'unauthorized' } },
      ]);
      expect(events.filter(event => event.kind === 'member-vault.recipients')).toMatchObject([
        { data: { approved: true, revokedDenied: true, recovery: true, foreignDenied: true } },
      ]);
    }
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 60_000);
