// ONE-ITEM-NEVER-ENDS-THE-TICK (#52042): repairSanity records one failed item and keeps going.
// The per-item try/catch in heal-sanity.ts is the landed behaviour. U1 is a synthetic pair of
// findings, not a live ledger measurement.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { repairSanity, type RepairPorts } from '../../../guardian/heal-sanity.js';
import { UNBOUNDED } from '../../../loops/step-budget.js';
import type { Finding, Sources } from '../../../guardian/host-sanity.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const NOW = new Date('2026-12-23T02:00:00.000Z');

function sources(root: string): Sources {
  return {
    policy: {
      idle_min: 30, watch_min: 30, pinned_hours: 24, pinned_cpu: 95, interval_min: 10, disk_passes: 2,
      pane_timeout_ms: 1000, budget_ms: 60_000, mirror_seed_timeout_ms: 1000, max_age_min: 30, roles: {},
    },
    disks: new Map(),
    registry: [],
    federation: { hosts: [], seats: {}, path: join(root, 'fed.yaml') },
    panes: [],
  } as unknown as Sources;
}

const findings: Finding[] = [
  { kind: 'seat-ambiguous', host: 'bad-host', detail: 'row/BAD h1/1/keep h1/1/drop' },
  { kind: 'seat-ambiguous', host: 'good-host', detail: 'row/GOOD h2/1/keep h2/1/drop' },
];

function seatFile(root: string): string {
  const file = join(root, 'seats.json');
  writeFileSync(file, JSON.stringify({
    version: 1,
    seats: [
      { address: 'BAD', host: 'bad-host', target: 'els:h1/1/keep', wake: 'els', replyBody: 'none', optIn: true },
      { address: 'GOOD', host: 'good-host', target: 'els:h2/1/keep', wake: 'els', replyBody: 'none', optIn: true },
    ],
  }));
  return file;
}

async function runRepair(root: string, ports: RepairPorts): Promise<{ threw: string | null; lines: string[] }> {
  mkdirSync(join(root, 'host-registry'), { recursive: true });
  ports = { ...ports, seats: seatFile(root) };
  const errors: string[] = [];
  try {
    await repairSanity(sources(root), findings, root, join(root, 'ledger.jsonl'), NOW, ports, errors, UNBOUNDED, 60_000);
  } catch (error) {
    return { threw: error instanceof Error ? error.message : String(error), lines: [] };
  }
  const { readFileSync } = await import('node:fs');
  const raw = readFileSync(join(root, 'host-registry/heal.jsonl'), 'utf8').trim();
  return { threw: null, lines: raw ? raw.split('\n') : [] };
}

function hostsOf(lines: string[]): string[] {
  return lines.map(line => { try { return JSON.parse(line).host as string; } catch { return ''; } });
}

/** C1: one item throws; it is recorded failed and the other item is still written. */
async function runCore(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = join(ctx.universeRoot, 'one-item');
  const seen: string[] = [];
  const ports: RepairPorts = {
    close: async (host) => {
      seen.push(host);
      if (host === 'bad-host') throw new Error('ONE-ITEM one host failed');
      return true;
    },
  };
  const { threw, lines } = await runRepair(root, ports);
  const hosts = hostsOf(lines);
  ctx.recorder.event('one-item.tick', { seen, hosts, threw });
  if (threw) return { ok: false, diff: threw, reason: 'one item ended the tick' };
  const rows = lines.map(l => { try { return JSON.parse(l) as { host: string; action: string }; } catch { return { host: '', action: '' }; } });
  const bad = rows.find(r => r.host === 'bad-host');
  const good = rows.find(r => r.host === 'good-host');
  if (!bad || !good) return { ok: false, diff: `wrote ${hosts.join(',') || 'none'}`, reason: 'both items were not recorded' };
  if (bad.action !== 'failed') return { ok: false, diff: JSON.stringify(bad), reason: 'the failed item was not marked failed' };
  if (!good.action.startsWith('closed')) return { ok: false, diff: JSON.stringify(good), reason: 'the other item did not continue' };
  return { ok: true };
}

/** E1: repair off — close always throws, so neither item is closed and the tick still finishes. */
async function runRepairOff(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = join(ctx.universeRoot, 'one-item-off');
  const ports: RepairPorts = { close: async () => { throw new Error('repair off'); } };
  const { threw, lines } = await runRepair(root, ports);
  ctx.recorder.event('one-item.repair-off', { threw, n: lines.length });
  const closed = !threw && lines.some(l => { try { return String(JSON.parse(l).action).startsWith('closed'); } catch { return false; } });
  if (threw) return { ok: false, diff: threw, reason: 'repair off ended the tick instead of recording the item' };
  if (closed) return { ok: false, diff: lines.join('\n'), reason: 'repair off still closed an item' };
  const failed = lines.filter(l => { try { return JSON.parse(l).action === 'failed'; } catch { return false; } });
  if (failed.length < 2) return { ok: false, diff: lines.join('\n'), reason: 'repair off did not mark both items failed' };
  return { ok: true };
}

/** U1: a synthetic pair drawn like today's ledger — one bad host, one good host, same tick. */
async function runSynthetic(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = join(ctx.universeRoot, 'one-item-ledger');
  const ports: RepairPorts = {
    close: async (host) => { if (host === 'bad-host') throw new Error('synthetic bad host'); return true; },
  };
  const { threw, lines } = await runRepair(root, ports);
  ctx.recorder.event('one-item.synthetic', { threw, n: lines.length });
  if (threw) return { ok: false, diff: threw, reason: 'synthetic item ended the tick' };
  const rows = lines.map(l => JSON.parse(l) as { host: string; action: string });
  const bad = rows.find(r => r.host === 'bad-host');
  const good = rows.find(r => r.host === 'good-host');
  if (!bad || bad.action !== 'failed' || !good || !good.action.startsWith('closed')) return { ok: false, diff: JSON.stringify(rows), reason: 'synthetic pair was not one failed and one continued' };
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'ONE-ITEM-NEVER-ENDS-THE-TICK', title: 'One failed item is recorded and the rest of the tick continues', run: runCore },
  { id: 'ONE-ITEM-REPAIR-OFF', title: 'With repair off the same scene is red', run: runRepairOff },
  { id: 'ONE-ITEM-SYNTHETIC-LEDGER', title: 'Synthetic incident drawn like today ledger', run: runSynthetic },
];
