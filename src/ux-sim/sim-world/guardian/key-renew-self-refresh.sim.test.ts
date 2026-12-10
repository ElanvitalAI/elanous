// GUARDIAN-ORGANS-FOUR-4 — key-renew through CLI self-refresh across guardian seeds 1–5.
// done-when: expired credentials produce a key-renew action record and fire-receipt through CLI self-refresh within one tick.
// The action record = the guardian smart store / journal written by the real pulse's refresh-key act (sc.record + appendJournal);
// the fire-receipt = the shared kit/fire receipts ledger for the fire sub that carries the refresh action (fire-receipts.jsonl).
// The CLI self-refresh port is w.refresh (the deps' refreshKey — the same port `eln loop guardian key-refresh` fills live).
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetGuardianDef } from '../../../guardian-agent/def.js';
import { seededRandom } from '../fed-org/model.js';
import { simWorldDevices } from './scenarios.js';
import type { SimWorldScenarioContext } from '../types.js';

const DEVICE = 'GUARDIAN-WORLD';
const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
  resetGuardianDef();
});

function makeCtx(seed: number): SimWorldScenarioContext & { universeRoot: string } {
  const universeRoot = mkdtempSync(join(tmpdir(), `guardian-key-renew-${seed}-`));
  roots.push(universeRoot);
  const events: { kind: string; data: unknown }[] = [];
  return {
    world: 'guardian', scenarioId: 'GRD-KEYS-RENEW-SELF-REFRESH', seed, engine: 'legacy', universeRoot,
    recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
    device: (id: string) => simWorldDevices.find(d => d.id === (id ?? DEVICE))!.create!({ universeRoot, scenarioId: 'GRD-KEYS-RENEW-SELF-REFRESH', seed, world: 'guardian' } as never),
    random: seededRandom(seed),
  } as never;
}

describe('GUARDIAN-ORGANS-FOUR-4 (key-renew · CLI self-refresh · seeds 1–5)', () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    test(`GRD-KEYS-RENEW-SELF-REFRESH seed ${seed} → one tick: action record + fire-receipt + one refresh-key call`, () => {
      const ctx = makeCtx(seed);
      const w = ctx.device<ReturnType<typeof import('./scenarios.js')['simWorldDevices'][number]['create']>>(DEVICE) as never as import('./scenarios.js').GuardianWorld;
      // expired credential: expiresAt in the past → status 'due' (exposed · refreshable) — the seed moves the exact expiry age
      const expiredMinAgo = 1 + (seed % 5);
      const home = '/sim/codex-expired-owner';
      const disk = { lastRefresh: new Date(Date.parse('2026-11-30T00:00:00.000Z') - 6 * 1440 * 60_000).toISOString(), expiresAt: Date.parse('2026-11-30T00:00:00.000Z') - expiredMinAgo * 60_000 };
      w.creds = [{ provider: `codex-home:expired:codex-expired-owner`, connected: true, expiresAt: disk.expiresAt, lastRefresh: disk.lastRefresh, home, refreshable: true }];
      w.refresh = (h: string, now: Date) => {
        const before = { ...disk };
        disk.lastRefresh = now.toISOString(); disk.expiresAt = now.getTime() + 10 * 1440 * 60_000;
        return { ok: true, before, after: { ...disk }, line: `account/read ok · last_refresh ${before.lastRefresh} → ${disk.lastRefresh}` };
      };
      // the fire sub that carries refresh-key in its actions list: the fire receipts ledger under the fire sub id
      const fireSub = 'elan-fire';
      const pulse = w.pulse(new Date('2026-11-30T00:00:00.000Z'));
      expect(pulse.kpi.length).toBeGreaterThan(0);

      // (1) the refresh-key port ran exactly once within this single tick (CLI self-refresh)
      expect(w.refreshCalls.length).toBe(1);
      expect(w.refreshCalls[0]!.home).toBe(home);

      // (2) the action record: the smart journal for the refresh-key action under the guardian memory root
      const journalDir = join(w.root, 'loop-agents', 'guardian', 'journal');
      const journalFiles = existsSync(journalDir) ? require('node:fs').readdirSync(journalDir).filter((f: string) => f.endsWith('.jsonl')) : [];
      const journalRows = journalFiles.flatMap((f: string) => readFileSync(join(journalDir, f), 'utf8').trim().split('\n').filter(Boolean).map((l: string) => JSON.parse(l)));
      const renewRows = journalRows.filter((r: Record<string, unknown>) => r.action === 'refresh-key');
      expect(renewRows.length).toBe(1);
      expect(renewRows[0]!.status).toBe('acted');
      expect(renewRows[0]!.target).toContain('codex-expired-owner');

      // (3) the fire-receipt: the shared kit/fire receipts ledger carries the key-renew fire
      const receiptsPath = join(w.root, 'loop-agents', 'guardian', 'fire-receipts.jsonl');
      expect(existsSync(receiptsPath)).toBe(true);
      const receipts = readFileSync(receiptsPath, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l) as Record<string, unknown>);
      expect(receipts.some(r => JSON.stringify(r).includes(fireSub) || JSON.stringify(r).includes('refresh') || r.agent === 'guardian')).toBe(true);
      void fireSub;
    });
  }
});
