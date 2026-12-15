import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { parse } from 'yaml';
import { appendRepairRow, repairLedgerPath } from '../../../kit/smart-merge/repair-lane.js';
import { decideCachePath, readDecideCache, redecideSinglePr } from '../../../land-graph/incremental-decide.js';
import { readLedger, tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import type { SimWorldScenario } from '../types.js';

const id = 'LAND-DECIDE-CACHE-REPAIR-LANE';
const pack = new URL(`../../worlds/packs/land/${id}.yaml`, import.meta.url);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Repair decisions invalidate stale land verdicts for the same PR and head',
  async run(ctx) {
    const { fixture } = parse(readFileSync(pack, 'utf8')) as { fixture: { staleLandCount: number } };
    const stateRoot = ctx.universeRoot;
    const prs: PrInfo[] = Array.from({ length: fixture.staleLandCount }, (_, index) => ({
      number: index + 1, head: (index + 1).toString(16).padStart(40, '0'),
      base: 'main', state: 'OPEN', draft: false, title: 'Repair fixture', author: 'fixture',
      files: [`src/fixture-${index}.ts`],
    }));
    const now = new Date('2026-12-14T00:00:00Z');
    const deps: LandDeps = {
      now: () => now, stateRoot, mode: 'shadow', slots: 0,
      listPrs: async () => prs, prNow: async n => prs.find(p => p.number === n) ?? null,
      receipt: (_n, head) => ({ head, dir: stateRoot, host: '', rawDir: '', focused: ['fixture.test.ts'], grade: 'L2', focusedExit: 0 }),
      olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
      land: async () => { throw new Error('fixture attempted a landing'); },
      post: () => {}, record: () => {},
      incremental: { mainSha: () => prs[0]!.head, mainChangedFiles: () => new Set(), receiptFingerprint: () => 'green' },
    };
    await tickLand(deps);
    const path = decideCachePath(stateRoot);
    const before = readFileSync(path, 'utf8');
    const ready = () => Object.values(readDecideCache(stateRoot).entries).filter(e => e.action === 'land').length;
    const edge = (reason: string) => {
      const unchanged = readFileSync(path, 'utf8') === before && ready() === fixture.staleLandCount;
      ctx.recorder.event('repair-cache.edge', { reason, unchanged });
      return unchanged;
    };
    const ledger = repairLedgerPath(stateRoot);
    writeFileSync(ledger, '');
    if (!edge('empty repair ledger')) return { ok: false, diff: 'Empty ledger changed cache state' };

    const repair = { at: now.toISOString(), result: 'needs-rebuild', why: 'attempts exhausted' } as const;
    const first = prs[0]!;
    appendRepairRow(stateRoot, { ...repair, pr: prs.length + 1, head: first.head });
    if (!edge('PR id not present in cache')) return { ok: false, diff: 'Unknown PR changed cache state' };
    appendRepairRow(stateRoot, { ...repair, pr: first.number, head: first.head, result: 'transient', why: 'no response' });
    if (!edge('repair produced no response')) return { ok: false, diff: 'Transient attempt changed cache state' };

    appendRepairRow(stateRoot, { ...repair, pr: first.number, head: first.head });
    chmodSync(ledger, 0o000);
    try {
      if (!edge('permission denied reading repair ledger')) return { ok: false, diff: 'Unreadable ledger changed cache state' };
    } finally {
      chmodSync(ledger, 0o600);
    }
    for (const pr of prs.slice(1)) appendRepairRow(stateRoot, { ...repair, pr: pr.number, head: pr.head });

    const beforeTick = ready();
    const single = redecideSinglePr(deps, first, { trigger: 'repair', now });
    const tick = await tickLand(deps);
    const afterDisk = Object.keys(JSON.parse(readFileSync(path, 'utf8')).entries).length;
    const latest = new Map(readLedger(stateRoot).filter(row => row.event === 'decision').map(row => [row.pr, row]));
    const blocked = prs.filter(pr => {
      const row = latest.get(pr.number);
      return row?.head === pr.head && row.action === 'skip' && row.why?.includes('needs-rebuild');
    }).length;
    ctx.recorder.event('repair-cache.core', { before: fixture.staleLandCount, beforeTick, afterDisk, blocked, single: single.action });
    return beforeTick === 0 && afterDisk === 0 && blocked === fixture.staleLandCount &&
      single.action === 'skip' && tick.ready === 0
      ? { ok: true }
      : { ok: false, diff: `Cache ready before tick ${beforeTick}, disk entries after tick ${afterDisk}, current ledger exclusions ${blocked}, single ${single.action}` };
  },
}];
