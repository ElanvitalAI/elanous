// Synthetic TC board through the shipped listed-tick and organ runner; only brain, mail and clock are faked.
import { Database } from 'bun:sqlite';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { elanOrganObserveWith, type KindRunner } from '../../../loop-agent/v3/kind-runners.js';
import { runListedTick } from '../../../loop-agent/v3/listed-tick.js';
import { budget } from '../../../kit/tick-clock/index.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { liveLadder } from '../../../kit/elan-resident/ladder.js';
import type { ElanContractFile, ElanOrganDeps } from '../../../kit/elan-resident/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const start = Date.parse('2026-12-19T00:00:00.000Z');
const at = (m: number) => new Date(start + m * 60_000);
type Seen = { users: string[]; contracts: ElanContractFile[]; lints: Array<{key: string; to: string}> };

function board(root: string) {
  mkdirSync(join(root, 'release'), { recursive: true });
  const db = new Database(join(root, 'release', 'features.sqlite'));
  try {
    db.exec(`CREATE TABLE features (id TEXT PRIMARY KEY, title TEXT NOT NULL, owner TEXT, kind TEXT, created_at TEXT NOT NULL);
      CREATE TABLE assignments (feature_id TEXT NOT NULL, version TEXT NOT NULL, status TEXT NOT NULL, owner TEXT, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL, priority TEXT, PRIMARY KEY(feature_id, version));
      CREATE TABLE release_schedules (version TEXT PRIMARY KEY, cut_at TEXT NOT NULL, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL);`);
    db.run(`INSERT INTO release_schedules VALUES ('0.4.20', '2026-12-20T19:00:00.000Z', '2026-12-10T00:00:00.000Z', 'sim')`);
    db.transaction(() => {
      for (let i = 0; i < 230; i++) {
        const id = `TC-WAIT-${String(i).padStart(3, '0')}`;
        const since = at(-200 + i % 60).toISOString();
        db.run('INSERT INTO features VALUES (?, ?, ?, NULL, ?)', [id, id, 'TC', since]);
        db.run('INSERT INTO assignments VALUES (?, ?, ?, NULL, ?, ?, ?)', [id, '0.4.20', 'yellow', since, 'sim', 'P1']);
      }
    })();
  } finally { db.close(); }
}
function idle(user: string): string {
  const i = user.indexOf('## 지금 대상이 없는 기관');
  if (i < 0) return '';
  const j = user.indexOf('\n## ', i + 3);
  return user.slice(i, j > 0 ? j : undefined);
}
async function ticks(root: string, ladder: boolean, extra?: string): Promise<Seen> {
  board(root);
  const compiled = lintAgentDir(join(repo, 'graphs/loop-agents/tc-super-agent'), { triggersDir: join(repo, 'graphs/triggers') }).compiled;
  if (!compiled) throw new Error('TC agent definition did not compile');
  const c = structuredClone(compiled);
  // structuredClone gives us a mutable runtime copy; the compiled contract is readonly by design.
  const organs = c.elan?.contract?.organs as Record<string, readonly string[]> | undefined;
  if (!organs) throw new Error('TC contract organs missing');
  // Synthetic historical contract: the breached board KPI names a bodyless organ.
  organs.seat_cells_waiting = ['scale-dispatch'];
  if (extra) {
    organs.organ_contract_breaches = [...(organs.organ_contract_breaches ?? []), extra];
  }
  const old = { ...c, actions: c.actions.filter(a => a.id !== 'scale-dispatch') };
  const seen: Seen = { users: [], contracts: [], lints: [] };
  const deps: ElanOrganDeps = {
    agentId: 'tc-super-agent', existence: 'tc-super-agent 엘란', build: () => null,
    brain: () => ({ async complete(_system, user) { seen.users.push(user); return { model: 'stub-apex', text: '{"picks":[],"missing":[]}' }; } }),
    contract: { write: f => { seen.contracts.push(f); }, missing: () => undefined,
      lint: (key, to) => { seen.lints.push({ key, to }); return seen.lints.length; }, measureOwner: () => null,
      ...(ladder ? { ladder: liveLadder(root) } : {}) },
    receipt: () => undefined, repair: () => 1, owners: () => ['OP', 'TC', 'GUARDIAN', 'DSP', 'RUN-DOCTOR', 'COS', 'FED-AUDITOR'],
  };
  const specs = loadOrgans().flatMap(x => x.spec ? [x.spec] : []);
  const runners: Record<string, KindRunner> = {
    'board.read': async () => ({ summary: {}, text: 'stub' }),
    'elan-organ.observe': elanOrganObserveWith({ mail: () => undefined, organs: () => specs, liveness: () => false, railProbe: () => false }),
    'loop-scale-out.dispatch': async () => ({ summary: {}, text: 'stub' }),
    'risk-report.respond': async () => ({ summary: {}, text: 'stub' }),
  };
  const home = join(root, 'loop-agents', 'tc-super-agent');
  for (const minute of extra ? [0] : [0, 35, 40]) {
    const now = at(minute);
    const train = join(root, 'loop-agents', 'train-manager');
    mkdirSync(train, { recursive: true });
    writeFileSync(join(train, 'last-tick.json'), JSON.stringify({ at: now.toISOString(), kpiOk: true, acted: 1 }));
    await runListedTick({ agentId: 'tc-super-agent', stateRoot: root, home, compiled: old, level: 'live', wall: budget('none', {}),
      startedMs: now.getTime(), nowMs: now.getTime(), now: () => now, runners, supervisor: 'OP', deps: async () => deps });
  }
  return seen;
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-43BED59EFB0CEBAB58A0-PROOF',
  title: 'TC bodyless organ is routed through the real listed tick',
  async run(ctx) {
    const on = await ticks(join(ctx.universeRoot, 'with-ladder'), true);
    const missing = on.contracts.flatMap(c => c.records).filter(r => r.kind === 'missing-organ' && String(r.organ).includes('scale-dispatch')).length;
    const observed = { prompts: on.users.length, idle: on.users.some(u => idle(u).includes('scale-dispatch')), missing, lints: on.lints };
    ctx.recorder.event('listed-tick', observed);
    if (observed.prompts < 1 || observed.idle !== false || observed.missing !== 0 || JSON.stringify(observed.lints) !== JSON.stringify([{ key: 'contract-bodyless-organ:tc-super-agent:scale-dispatch', to: 'COS' }]))
      return simWorldFailure(JSON.stringify(observed), 'TC routes the bodyless organ once and never reports it idle or missing');
    const ghost = await ticks(join(ctx.universeRoot, 'new-organ'), true, 'ghost-organ');
    const keys = ghost.lints.map(l => l.key).sort();
    ctx.recorder.event('new-bodyless-organ', { keys });
    if (JSON.stringify(keys) !== JSON.stringify(['contract-bodyless-organ:tc-super-agent:ghost-organ', 'contract-bodyless-organ:tc-super-agent:scale-dispatch']))
      return simWorldFailure(JSON.stringify(keys), 'a newly unbound organ gets its own lint');
    const off = await ticks(join(ctx.universeRoot, 'without-ladder'), false);
    const exposed = off.users.some(u => idle(u).includes('scale-dispatch'));
    ctx.recorder.event('without-ladder', { exposed });
    if (!exposed) return simWorldFailure(JSON.stringify({ exposed }), 'without the ladder the old idle organ remains visible');
    return { ok: true };
  },
}];
