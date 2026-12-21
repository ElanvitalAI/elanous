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
import { fileReceipt, elanBrainReceiptsPath, type ElanOrganDeps } from '../../../kit/elan-resident/index.js';
import { pulseElanStatePath, pulseElanPicksPath } from '../../../kit/elan-resident/pulse.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-BRAIN-PICK-ACTS', title: 'TC violation → apex pick → next tick prescription',
  async run(ctx) {
    const universeRoot = ctx.universeRoot;
    const T0 = new Date('2026-12-17T00:00:00.000Z');
    const at = (m: number) => new Date(T0.getTime() + m * 60_000);
    const AGENT = 'tc-super-agent';
    const compiled = (id = AGENT) => {
      const c = lintAgentDir(join(import.meta.dir, '../../../../graphs/loop-agents', id), { triggersDir: join(import.meta.dir, '../../../../graphs/triggers') }).compiled;
      if (!c) throw new Error(`${id} agent.yaml does not compile`);
      return c;
    };

    const c = compiled();
    const organs = loadOrgans(undefined, undefined, []).flatMap(x => x.spec ? [x.spec] : []);
    // U1: only the queue depth breaches. All cells are less than an hour old.
    function world() {
      const root = join(universeRoot, 'tc-brain-wiring');
      mkdirSync(root, { recursive: true });
      mkdirSync(join(root, 'release'), { recursive: true });
      const db = new Database(join(root, 'release', 'features.sqlite'));
      db.exec(`CREATE TABLE features (id TEXT PRIMARY KEY, title TEXT NOT NULL, owner TEXT, kind TEXT, created_at TEXT NOT NULL);
        CREATE TABLE assignments (feature_id TEXT NOT NULL, version TEXT NOT NULL, status TEXT NOT NULL, owner TEXT, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL, priority TEXT, PRIMARY KEY(feature_id, version));
        CREATE TABLE release_schedules (version TEXT PRIMARY KEY, cut_at TEXT NOT NULL, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL);`);
      db.run(`INSERT INTO release_schedules VALUES ('0.4.18', '2026-12-18T19:00:00.000Z', '2026-12-10T00:00:00.000Z', 'sim')`);
      db.exec(`WITH RECURSIVE queue(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM queue WHERE n < 687)
        INSERT INTO features SELECT printf('TC-%03d', n), 'Queued', 'TC', NULL, '2026-12-17T00:00:00.000Z' FROM queue;
        INSERT INTO assignments SELECT id, '0.4.18', 'yellow', NULL, created_at, 'sim', 'P0' FROM features;`);
      db.close();
      return root;
    }

    const brainCalls: string[] = [];
    type Answer = { action: string; target: string } | null | 'offline';
    const deps = (root: string, pick: Answer): ElanOrganDeps => ({
      agentId: AGENT, existence: 'TC coordinator', build: () => null,
      receipt: fileReceipt(root, AGENT), owners: () => ['OP'],
      brain: model => pick === 'offline' ? null : { async complete() {
        brainCalls.push(model);
        return { model, text: JSON.stringify({ picks: pick ? [{ ...pick, why: 'Persistent queue breach' }] : [], missing: [] }) };
      } },
      contract: { write: () => undefined, missing: () => undefined },
    });

    async function tick(root: string, now: Date, pick: Answer, snapshot?: object) {
      // Keep the unrelated sub-coordinator healthy in this isolated TC-breach world.
      const train = join(root, 'loop-agents', 'train-manager');
      mkdirSync(train, { recursive: true });
      writeFileSync(join(train, 'last-tick.json'), JSON.stringify({ at: now.toISOString(), kpiOk: true, acted: 1 }));
      const organ = elanOrganObserveWith({ mail: () => undefined, liveness: () => false, organs: () => organs });
      const seen: Record<string, string[]> = {};
      const spy = (id: string, inner?: KindRunner): KindRunner => async a => {
        seen[id] = (a.picks ?? []).map(p => `${p.action}:${p.target}`);
        return inner ? inner(a) : { summary: {}, text: `${id} stub` };
      };
      const runners: Record<string, KindRunner> = {
        'elan-organ.observe': spy('organ', snapshot ? async () => {
          const home = join(root, 'loop-agents', AGENT);
          mkdirSync(home, { recursive: true });
          writeFileSync(join(home, 'organ-observe.json'), JSON.stringify({ ...snapshot, at: now.toISOString() }));
          return { summary: snapshot, text: 'Persistent queue breach', acted: false };
        } : organ), 'loop-scale-out.dispatch': spy('dispatch'), 'risk-report.respond': spy('risk-respond'),
      };
      const result = await runListedTick({ agentId: AGENT, stateRoot: root, home: join(root, 'loop-agents', AGENT), compiled: c, level: 'live',
        wall: budget('none', {}), startedMs: now.getTime(), nowMs: now.getTime(), now: () => now, runners, supervisor: 'OP', deps: async () => deps(root, pick) });
      const pass = result.elanPass as { incidents: string[]; facts: string[] };
      if (!pass?.incidents || result.walked.failed) throw new Error(JSON.stringify(result.elanPass));
      return { ...result, seen, pass };
    }
    const picksFile = (root: string) => JSON.parse(readFileSync(pulseElanPicksPath(root, AGENT), 'utf8')) as { at: string; picks: unknown[]; leases?: number };

    const rxIds = (root: string): string[] => (existsSync(prescriptionsPath(root, 'tc'))
      ? readFileSync(prescriptionsPath(root, 'tc'), 'utf8').trim().split('\n').filter(Boolean).map(l => (JSON.parse(l) as { id: string }).id) : []);

    const root = world();
    const PICK = { action: 'prescribe-front-red', target: 'self' };
    await tick(root, T0, PICK);
    const initialRows = rxIds(root).filter(id => id.startsWith('tc:TC-'));
    const t1 = await tick(root, at(30), PICK);
    const queued = picksFile(root).picks.length;
    const callsAtPick = brainCalls.length;
    const t2 = await tick(root, at(40), null);

    const allRows = readFileSync(prescriptionsPath(root, 'tc'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const newRows = allRows.filter(r => r.id === `${initialRows[0]}#brain@${at(30).toISOString()}`);
    const row = newRows[0];
    const state = JSON.parse(readFileSync(pulseElanStatePath(root, AGENT), 'utf8'));
    const acted = state.acted['prescribe-front-red:self'];
    const consumed = t2.walked.runs.filter(r => r.picked?.['prescribe-front-red:self']?.ok).length;
    const observed = { model: brainCalls[0], acted, consumed, dropped: queued - consumed,
      breach: t1.pass.facts.find(f => f.includes('seat_cells_waiting 687 > 200')), initialRows, callsAtPick, picks: t1.picks, queued,
      seen: t2.seen, outcome: t2.walked.runs.find(r => r.node === 'organ')?.picked?.['prescribe-front-red:self'],
      remaining: picksFile(root).picks.length, rowCount: newRows.length,
      row: row && { id: row.id, owner: row.owner, door: row.door, due: row.due, verify: row.verify } };
    ctx.recorder.event('tc-brain-pick.observed', observed);
    const ok = observed.breach && observed.dropped === 0 && acted === at(40).toISOString() && observed.model === 'apex' && initialRows.length === 1 && callsAtPick === 1
      && JSON.stringify(t1.picks) === JSON.stringify(['prescribe-front-red self']) && queued === 1
      && JSON.stringify(t2.seen) === JSON.stringify({ organ: ['prescribe-front-red:self'], dispatch: [], 'risk-respond': [] })
      && observed.outcome?.ok === true && observed.remaining === 0 && allRows.filter(r => r.kpi === 'seat_cells_waiting').length === 2 && newRows.length === 1
      && typeof row.owner === 'string' && row.owner.length > 0 && typeof row.door === 'string' && row.door.startsWith('eln work next')
      && typeof row.due === 'string' && Number.isFinite(Date.parse(row.due)) && typeof row.verify === 'string' && row.verify === 'seat_cells_waiting <= 200';
    if (!ok) return { ok: false, reason: 'TC brain pick was not consumed into one complete prescription', diff: JSON.stringify(observed) };
    // Replay the same observed breach through the listed door for the failure cases.
    const snapshot = JSON.parse(readFileSync(join(root, 'loop-agents', AGENT, 'organ-observe.json'), 'utf8'));
    const edge = join(universeRoot, 'answers');
    const before = brainCalls.length;
    await tick(edge, T0, null, snapshot);
    const invalid = await tick(edge, at(30), { action: 'outside', target: 'self' }, snapshot);
    const empty = await tick(edge, at(35), null, snapshot);
    const capped = await tick(edge, at(40), PICK, snapshot);
    const receipts = readFileSync(elanBrainReceiptsPath(edge, AGENT), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const offline = join(universeRoot, 'offline');
    await tick(offline, T0, 'offline', snapshot);
    const fallback = await tick(offline, at(30), 'offline', snapshot);
    const evidence = {
      rejected: receipts[0]?.rejected, empty: empty.pass.facts.find(f => f.includes('Brain returned no action')),
      calls: brainCalls.length - before, limit: c.policies.brain_per_hour_max,
      blocked: fallback.pass.incidents.filter(k => k === `elan-brain-blocked:${AGENT}`),
      unexpected: [invalid, empty, capped, fallback].flatMap(t => [...t.picks, ...t.seen.organ!, ...t.pass.incidents.filter(k => k.includes('acted-0') && t !== capped)]),
    };
    ctx.recorder.event('tc-brain-pick.failures', evidence);
    if (evidence.rejected?.[0] !== 'Rejected outside:self — outside the action table' || !evidence.empty ||
        evidence.calls !== evidence.limit || receipts.length !== evidence.limit || evidence.blocked.length !== 1 ||
        evidence.unexpected.length || fallback.walked.runs.find(r => r.node === 'organ')?.outcome !== 'ok')
      return { ok: false, diff: JSON.stringify(evidence) };

    const judge = 'judge-butler';
    const jb = compiled(judge);
    const home = join(root, 'loop-agents', judge);
    mkdirSync(home, { recursive: true });
    writeFileSync(pulseElanPicksPath(root, judge), JSON.stringify({ at: T0.toISOString(), picks: [{ action: 'yellow-green-sign', target: 'self', why: 'Sign' }] }));
    const routed: string[] = [];
    const runner: KindRunner = async a => {
      for (const pick of a.picks ?? []) routed.push(`${a.node?.node_id}:${pick.action}:${pick.target}`);
      const sign = a.picks?.find(p => p.action === 'yellow-green-sign');
      return { summary: {}, text: 'Judge port', ...(sign ? { picked: { [`${sign.action}:${sign.target}`]: { ok: true, line: 'Signed' } } } : {}) };
    };
    await runListedTick({ agentId: judge, compiled: jb, stateRoot: root, home, level: 'live', supervisor: 'OP',
      wall: budget('none', {}), startedMs: at(5).getTime(), nowMs: at(5).getTime(), now: () => at(5),
      runners: Object.fromEntries(jb.body.nodes.map(n => [n.kind, runner])), deps: async () => ({ ...deps(root, 'offline'), agentId: judge }) });
    const signed = JSON.parse(readFileSync(pulseElanStatePath(root, judge), 'utf8')).acted['yellow-green-sign:self'];
    ctx.recorder.event('judge-brain-pick.routed', { routed, signed });
    return signed === at(5).toISOString() && routed.length === 1 && routed[0] === 'tick:yellow-green-sign:self' ? { ok: true } : { ok: false, diff: JSON.stringify(routed) };
  }
}];
