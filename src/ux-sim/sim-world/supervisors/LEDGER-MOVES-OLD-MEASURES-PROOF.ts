import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { compactPolicyPath, compactResourceLedger, parseCompactPolicy, rowsWithMoved } from '../../../resource-ledger/compact.js';
import { readResourceLedger, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import type { SimWorldScenario } from '../types.js';

const now = new Date('2026-12-24T00:00:00Z');
const minutesAgo = (m: number) => new Date(now.getTime() - m * 60_000).toISOString();
const text = (rows: readonly unknown[]) => rows.map(r => `${JSON.stringify(r)}\n`).join('');

/** One host and one vm measured for days, with an outage, a declared stop and a registry write in the middle. */
function days(seed: number, keepHours: number) {
  const host = `sim-${seed}`, id = `host:${host}`, vm = `vm:${host}`;
  const row = (by: string, m: number, meta: object, more: object = {}, actor = id) => ({ event: 'world-actor', at: minutesAgo(m), by,
    actor: { id: actor, kind: actor.split(':')[0], mode: 'owner', host, ...more, meta } });
  const old = (keepHours + 48) * 60;
  const lease = (m: number, health: string, actor = id) => row('loop:guardian/lease', m, { load: m, health, factsAt: minutesAgo(m) }, { registered: true }, actor);
  const ready = (m: number) => row('loop:heal/readiness', m, { readiness: { at: minutesAgo(m) }, capability: { git: { ok: true, at: minutesAgo(m) } } }, {}, vm);
  const kept = [
    row('OP', old + 9, { registryState: 'live', first: true }, { registered: true, owner: 'OP' }), row('OP', old + 9, { market: 'spot' }, { registered: true }, vm),
    lease(old + 8, 'ok'), ready(old + 8),
    lease(old - 40, 'unhealthy'), lease(old - 41, 'ok'),
    row('loop:guardian/lease', old - 60, { registryHealth: 'down', registryReason: 'no answer' }),
    row('loop:guardian/lease', old - 61, { load: 1 }, { declaredState: 'off' }), row('loop:guardian/lease', old - 62, { load: 1 }, { declaredState: 'live' }),
    row('loop:guardian/lease', old - 63, { onlyOnce: seed }), // nobody says this again
  ];
  const repeated = [...Array(30).keys()].flatMap(i => [lease(old - 100 - i, 'ok'), ready(old - 100 - i)]);
  const recent = [...Array(5).keys()].flatMap(i => [lease(60 - i, 'ok'), ready(60 - i)]);
  return { host, id, vm, kept, repeated, recent, lease, ready, rows: [...kept, ...repeated, ...recent] };
}
const fail = (reason: string, diff?: unknown) => ({ ok: false as const, reason, diff: JSON.stringify(diff ?? null).slice(0, 600) });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LEDGER-MOVES-OLD-MEASURES-PROOF',
  title: 'Old repeated host measurements move to the archive; the folded world stays the same to the byte, through a late row and a kill',
  async run(ctx) {
    const policy = { ...parseCompactPolicy(readFileSync(compactPolicyPath(), 'utf8')), minBytes: 0 };
    const keepHours = policy.measureHours;
    const w = days(ctx.seed, keepHours);
    const fold = (path: string) => JSON.stringify(foldWorld(readResourceLedger(path), now));
    const ledger = (name: string) => {
      const path = resourceLedgerPath(join(ctx.universeRoot, name));
      mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text(w.rows));
      return path;
    };

    // 1. only repeats move, each byte is in the archive, and the world reads the same
    const plain = ledger('plain'); const before = fold(plain);
    // a reader of the history sees the same rows before and after they moved, also from the middle of what moved
    const history = () => [w.repeated[0]!.at, w.repeated[20]!.at, w.recent[0]!.at].map(from => rowsWithMoved(plain, Date.parse(from), '"loop:heal/readiness"').map(r => r.at));
    const whole = history();
    if (whole.map(h => h.length).join() !== '35,25,5') return fail('history-before', whole.map(h => h.length));
    const report = compactResourceLedger(plain, policy, now);
    if (report.outcome !== 'compacted' || report.movedRows !== w.repeated.length) return fail('only-the-repeats-move', report);
    if (readFileSync(plain, 'utf8') !== text([...w.kept, ...w.recent])) return fail('transitions-stay', readFileSync(plain, 'utf8'));
    if (readFileSync(report.segment!, 'utf8') !== text(w.repeated)) return fail('archive-holds-every-moved-byte');
    if (fold(plain) !== before) return fail('fold-changed', fold(plain));
    if (JSON.stringify(history()) !== JSON.stringify(whole)) return fail('history-lost-the-moved-rows', history());
    if (compactResourceLedger(plain, policy, now).outcome !== 'nothing') return fail('second-pass-moves-more');

    // 2. rows written while the pass runs are kept, and they land on the same earlier fields
    const busy = ledger('busy');
    const late = text([w.lease(0, 'unhealthy'), w.ready(0)]);
    writeFileSync(`${busy}.want`, text(w.rows) + late);
    const during = compactResourceLedger(busy, policy, now, { beforeLock: () => appendFileSync(busy, late) });
    if (during.outcome !== 'compacted' || !readFileSync(busy, 'utf8').endsWith(late)) return fail('late-row-lost', during);
    if (fold(busy) !== fold(`${busy}.want`)) return fail('late-row-folds-differently');

    // 3. the compactor is killed after it wrote the archive, before the rename: the ledger is the old file, and the next run finishes
    const killed = ledger('killed'); const inode = statSync(killed).ino;
    const code = `const c = await import(${JSON.stringify(join(import.meta.dir, '../../../resource-ledger/compact.ts'))});`
      + `c.compactResourceLedger(${JSON.stringify(killed)}, ${JSON.stringify(policy)}, new Date(${now.getTime()}), { beforeLock: () => process.kill(process.pid, 'SIGKILL') });`;
    const child = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8', timeout: 60_000 });
    if (child.signal !== 'SIGKILL') return fail('child-was-not-killed', child.stderr);
    if (statSync(killed).ino !== inode || readFileSync(killed, 'utf8') !== text(w.rows)) return fail('kill-changed-the-ledger');
    const again = compactResourceLedger(killed, policy, now);
    if (again.outcome !== 'compacted' || again.movedRows !== w.repeated.length || fold(killed) !== before) return fail('next-run-does-not-finish', again);
    return { ok: true };
  },
}];
