// Real listed tick + TC organ + prescription ledger; only brain and unrelated body ports are stubs.
import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { elanOrganObserveWith, type KindRunner } from '../../../loop-agent/v3/kind-runners.js';
import { runListedTick } from '../../../loop-agent/v3/listed-tick.js';
import { budget } from '../../../kit/tick-clock/index.js';
import { prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import type { ElanOrganDeps } from '../../../kit/elan-resident/index.js';
import { leasePulseElanPicks, pulseElanPicksPath } from '../../../kit/elan-resident/pulse.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
 id: 'TC-BRAIN-PICK-ACTS', title: 'TC violation → apex pick → next tick prescription',
 async run(ctx) {
 const universeRoot = ctx.universeRoot;
 const T0 = new Date('2026-12-17T00:00:00.000Z');
 const at = (m: number) => new Date(T0.getTime() + m * 60_000);
const AGENT = 'tc-super-agent';
const compiled = () => {
  const c = lintAgentDir(join(import.meta.dir, '../../../../graphs/loop-agents', AGENT), { triggersDir: join(import.meta.dir, '../../../../graphs/triggers') }).compiled;
  if (!c) throw new Error('tc-super-agent agent.yaml does not compile');
  return c;
};

/** one TC yellow cell waiting two days on an uncut board → oldest_cell_wait_min breach (target 1440) */
function world() {
  const root = join(universeRoot, 'tc-brain-wiring');
  mkdirSync(root, { recursive: true });
  mkdirSync(join(root, 'release'), { recursive: true });
  const db = new Database(join(root, 'release', 'features.sqlite'));
  db.exec(`CREATE TABLE features (id TEXT PRIMARY KEY, title TEXT NOT NULL, owner TEXT, kind TEXT, created_at TEXT NOT NULL);
    CREATE TABLE assignments (feature_id TEXT NOT NULL, version TEXT NOT NULL, status TEXT NOT NULL, owner TEXT, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL, priority TEXT, PRIMARY KEY(feature_id, version));
    CREATE TABLE release_schedules (version TEXT PRIMARY KEY, cut_at TEXT NOT NULL, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL);`);
  db.run(`INSERT INTO release_schedules VALUES ('0.4.18', '2026-12-18T19:00:00.000Z', '2026-12-10T00:00:00.000Z', 'sim')`);
  db.run(`INSERT INTO features VALUES ('TC-OLD', 'TC-OLD', 'TC', NULL, '2026-12-15T00:00:00.000Z')`);
  db.run(`INSERT INTO assignments VALUES ('TC-OLD', '0.4.18', 'yellow', NULL, '2026-12-15T00:00:00.000Z', 'sim', 'P0')`);
  db.close();
  return root;
}

const brainCalls: string[] = [];
const deps = (pick: { action: string; target: string } | null): ElanOrganDeps => ({
  agentId: AGENT, existence: 'TC 슈퍼 엘란', build: () => null,
  brain: () => ({ async complete(_s: string, user: string) {
    brainCalls.push(user);
    return { model: 'stub-apex', text: JSON.stringify({ picks: pick ? [{ ...pick, why: '같은 앞 빨강이 35분째 — 다시 처방' }] : [], missing: [] }) };
  } }),
  contract: { write: () => undefined, missing: () => undefined },
});

/** one tick through the REAL listed entry (runListedTick = what cli.ts calls) · stub runners for the non-organ nodes · stub brain */
async function tick(root: string, now: Date, pick: { action: string; target: string } | null, o: { crashAfterLease?: boolean } = {}) {
  // Keep the unrelated sub-coordinator healthy in this isolated TC-breach world.
  const train = join(root, 'loop-agents', 'train-manager');
  mkdirSync(train, { recursive: true });
  writeFileSync(join(train, 'last-tick.json'), JSON.stringify({ at: now.toISOString(), kpiOk: true, acted: 1 }));
  const c = compiled();
  const organ = elanOrganObserveWith({ mail: () => undefined, organs: () => loadOrgans().flatMap(x => (x.spec ? [x.spec] : [])) });
  const seen: Record<string, string[]> = {};
  const spy = (id: string, inner?: KindRunner): KindRunner => async a => {
    seen[id] = (a.picks ?? []).map(p => `${p.action}:${p.target}`);
    if (o.crashAfterLease && id === 'organ') throw new Error('killed mid-walk');
    return inner ? inner(a) : { summary: {}, text: `${id} stub` };
  };
  const runners: Record<string, KindRunner> = {
    'elan-organ.observe': spy('organ', organ), 'loop-scale-out.dispatch': spy('dispatch'), 'risk-report.respond': spy('risk-respond'),
  };
  const run = () => runListedTick({ agentId: AGENT, stateRoot: root, home: join(root, 'loop-agents', AGENT), compiled: c, level: 'live',
    wall: budget('none', {}), startedMs: now.getTime(), nowMs: now.getTime(), now: () => now, runners, supervisor: 'OP', deps: async () => deps(pick) });
  if (o.crashAfterLease) {
    // the process dies inside the walk: simulate by leasing and throwing before settle (the walk's own throw is a node error,
    // so crash = we never reach runListedTick's settle — lease directly, then stop)
    leasePulseElanPicks(root, AGENT, now.getTime(), 60);
    return { seen, crashed: true as const };
  }
  const r = await run();
  return { ...r, seen, crashed: false as const };
}
const picksFile = (root: string) => JSON.parse(readFileSync(pulseElanPicksPath(root, AGENT), 'utf8')) as { at: string; picks: unknown[]; leases?: number };

const rxIds = (root: string): string[] => (existsSync(prescriptionsPath(root, 'tc'))
  ? readFileSync(prescriptionsPath(root, 'tc'), 'utf8').trim().split('\n').filter(Boolean).map(l => (JSON.parse(l) as { id: string }).id) : []);


 const root = world();
 const PICK = { action: 'prescribe-front-red', target: 'self' };
 const t0 = await tick(root, T0, PICK);
 const initialRows = rxIds(root);
 const t1 = await tick(root, at(35), PICK);
 const queued = picksFile(root).picks.length;
 const callsAtPick = brainCalls.length;
 const t2 = await tick(root, at(45), null);
 if (t0.crashed || t1.crashed || t2.crashed) return { ok: false, diff: 'unexpected crash' };
 const allRows = readFileSync(prescriptionsPath(root, 'tc'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
 const newRows = allRows.filter(r => r.id === 'tc:TC-OLD@0.4.18@2026-12-15T00:00:00.000Z#brain@2026-12-17T00:35:00.000Z');
 const row = newRows[0];
 const observed = { model: compiled().elan?.brain?.model, initialRows, callsAtPick, picks: t1.picks, queued,
   seen: t2.seen, outcome: t2.walked.runs.find(r => r.node === 'organ')?.picked?.['prescribe-front-red:self'],
   remaining: picksFile(root).picks.length, rowCount: newRows.length,
   row: row && { id: row.id, owner: row.owner, door: row.door, due: row.due, verify: row.verify } };
 ctx.recorder.event('tc-brain-pick.observed', observed);
 const ok = observed.model === 'apex' && initialRows.length === 1 && callsAtPick === 1
   && JSON.stringify(t1.picks) === JSON.stringify(['prescribe-front-red self']) && queued === 1
   && JSON.stringify(t2.seen) === JSON.stringify({ organ: ['prescribe-front-red:self'], dispatch: [], 'risk-respond': [] })
   && observed.outcome?.ok === true && observed.remaining === 0 && newRows.length === 1
   && typeof row.owner === 'string' && row.owner.length > 0 && typeof row.door === 'string' && row.door.startsWith('eln work next')
   && typeof row.due === 'string' && Number.isFinite(Date.parse(row.due)) && typeof row.verify === 'string' && row.verify.includes('<=');
 return ok ? { ok: true } : { ok: false, reason: 'TC brain pick was not consumed into one complete prescription', diff: JSON.stringify(observed) };
 }
}];
