// TC dispatch has a body. Waiting cells still use the prescription ladder.
// Hermetic organs: repo-shipped only (installed host packs excluded — #48192 minih pregate saw 2 front rows where this tree alone gives 1).
// No shadow mode — the walk, the organ tick and the Elan organs are the live code; only the LLM and the mail port are stubs.
import { afterEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setGitCommandRunnerForTesting } from '../../git-fs/runner.js';
import { lintAgentDir } from '../../loop-agent/v3/agent-yaml.js';
import { elanOrganObserveWith, type KindRunner } from '../../loop-agent/v3/kind-runners.js';
import { runListedTick } from '../../loop-agent/v3/listed-tick.js';
import { budget } from '../tick-clock/index.js';
import { loadOrgans } from '../elan-organ/spec.js';
import { prescriptionsPath } from '../elan-organ/coordinator-observe.js';
import { readRx } from '../elan-ledger/index.js';
import type { ElanOrganDeps } from './index.js';

const T0 = new Date('2026-12-19T00:00:00.000Z');
const MIN = 60_000; // 출처: #40065 test clock unit — one minute in ms
const at = (m: number): Date => new Date(T0.getTime() + m * MIN);
const roots: string[] = [];
afterEach(() => { setGitCommandRunnerForTesting(undefined); for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
const AGENT = 'tc-super-agent';
type Compiled = NonNullable<ReturnType<typeof lintAgentDir>['compiled']>;
let cachedShipped: Compiled | undefined;
const shipped = (): Compiled => {
  if (cachedShipped) return cachedShipped;
  const c = lintAgentDir(join(import.meta.dir, '../../../graphs/loop-agents', AGENT), { triggersDir: join(import.meta.dir, '../../../graphs/triggers') }).compiled;
  if (!c) throw new Error('tc-super-agent agent.yaml does not compile');
  cachedShipped = c;
  return c;
};
const cachedOrgans = loadOrgans(undefined, undefined, []).flatMap(x => (x.spec ? [x.spec] : []));
// biome-ignore lint/suspicious/noExplicitAny: the compiled shape is read only at its elan.contract.organs path
const organsOf = (c: Compiled): Record<string, string[]> => (c as any).elan?.contract?.organs ?? {};
/** REPAIR-OFF: recreate the historical missing dispatch body */
const withoutDispatch = (): Compiled => { const c = structuredClone(shipped()); return { ...c, actions: c.actions.filter(a => a.id !== 'scale-dispatch') }; };

/** 230 TC yellow cells on an uncut board (count breach 230 > 200) */
function world(): string {
  const root = mkdtempSync(join(tmpdir(), 'tc-scale-dispatch-')); roots.push(root);
  mkdirSync(join(root, 'release'), { recursive: true });
  const db = new Database(join(root, 'release', 'features.sqlite'));
  db.exec(`CREATE TABLE features (id TEXT PRIMARY KEY, title TEXT NOT NULL, owner TEXT, kind TEXT, created_at TEXT NOT NULL);
    CREATE TABLE assignments (feature_id TEXT NOT NULL, version TEXT NOT NULL, status TEXT NOT NULL, owner TEXT, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL, priority TEXT, PRIMARY KEY(feature_id, version));
    CREATE TABLE release_schedules (version TEXT PRIMARY KEY, cut_at TEXT NOT NULL, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL);`);
  db.run(`INSERT INTO release_schedules VALUES ('0.4.20', '2026-12-20T19:00:00.000Z', '2026-12-10T00:00:00.000Z', 'sim')`);
  db.exec('BEGIN');
  for (let i = 0; i < 230; i++) {
    const id = `TC-WAIT-${String(i).padStart(3, '0')}`; const since = at(-200 + i % 60).toISOString();
    db.run('INSERT INTO features VALUES (?, ?, ?, NULL, ?)', [id, id, 'TC', since]);
    db.run('INSERT INTO assignments VALUES (?, ?, ?, NULL, ?, ?, ?)', [id, '0.4.20', 'yellow', since, 'sim', 'P1']);
  }
  db.exec('COMMIT');
  db.close();
  return root;
}

const ANSWER = JSON.stringify({ picks: [], missing: [] });
interface Seen { users: string[]; contracts: Array<{ records: ReadonlyArray<Record<string, unknown>> }> }

async function tick(root: string, now: Date, seen: Seen, compiled: Compiled) {
  const train = join(root, 'loop-agents', 'train-manager');
  mkdirSync(train, { recursive: true });
  writeFileSync(join(train, 'last-tick.json'), JSON.stringify({ at: now.toISOString(), kpiOk: true, acted: 1 }));
  const organ = elanOrganObserveWith({ mail: () => undefined, organs: () => cachedOrgans, liveness: () => false, railProbe: () => false });
  const runners: Record<string, KindRunner> = {
    'board.read': async () => ({ summary: {}, text: 'stub' }),
    'elan-organ.observe': organ, 'loop-scale-out.dispatch': async () => ({ summary: {}, text: 'stub' }), 'risk-report.respond': async () => ({ summary: {}, text: 'stub' }),
  };
  const deps: ElanOrganDeps = {
    agentId: AGENT, existence: 'TC 슈퍼 엘란', build: () => null,
    brain: () => ({ async complete(_system: string, user: string) { seen.users.push(user); return { model: 'stub-apex', text: ANSWER }; } }),
    contract: { write: (row) => { seen.contracts.push(row as { records: ReadonlyArray<Record<string, unknown>> }); }, missing: () => undefined },
    receipt: () => undefined,
    repair: () => 1,
    owners: () => ['OP', 'TC', 'GUARDIAN', 'DSP'],
  };
  return runListedTick({ agentId: AGENT, stateRoot: root, home: join(root, 'loop-agents', AGENT), compiled, level: 'live',
    wall: budget('none', {}), startedMs: now.getTime(), nowMs: now.getTime(), now: () => now, runners, supervisor: 'OP', deps: async () => deps });
}

const idleSection = (user: string): string => { const i = user.indexOf('## 지금 대상이 없는 기관'); return i < 0 ? '' : user.slice(i, user.indexOf('\n## ', i + 3) > 0 ? user.indexOf('\n## ', i + 3) : undefined); };
const missingScale = (seen: Seen): number => seen.contracts.flatMap(c => c.records).filter(r => r.kind === 'missing-organ' && String(r.organ).includes('scale-dispatch')).length;
const frontRows = (root: string) => readRx(prescriptionsPath(root, 'tc')).filter(r => r.kpi !== 'organ_slot_unbound');

async function breachWalk(compiled: Compiled) {
  // Rail install lag is unrelated to this scene: no uninstalled landings, regardless of host Git history.
  setGitCommandRunnerForTesting(() => ({ status: 0, stdout: '', stderr: '' }));
  const root = world();
  const seen: Seen = { users: [], contracts: [] };
  await tick(root, T0, seen, compiled);
  await tick(root, at(35), seen, compiled);
  await tick(root, at(40), seen, compiled);
  return { root, seen };
}

describe('TC-SCALE-DISPATCH-ORGAN', () => {
  test('CONTRACT: TC binds reassignments to dispatch and waiting cells to the prescription ladder', () => {
    const organs = organsOf(shipped());
    expect(organs.seat_cells_waiting).toEqual(['prescribe-front-red']);
    expect(organs.capsule_reassignments).toEqual(['scale-dispatch']);
  });

  test('BREACH: count breach → one ladder row (DSP → GUARDIAN → OP) · the brain turn shows no idle scale-dispatch · 0 missing scale-dispatch', async () => {
    const { root, seen } = await breachWalk(shipped());
    const rows = frontRows(root);
    console.log('DIAGNOSTIC rows', JSON.stringify(rows.map(r => ({ kpi: r.kpi, actor: r.actor, symptom: r.symptom }))));
    expect(rows.length).toBe(1);
    expect(rows[0]!.actor).toBe('DSP');
    expect(rows[0]!.succession[0]).toBe('GUARDIAN');
    expect(rows[0]!.succession).not.toContain('TC');
    expect(seen.users.length).toBeGreaterThanOrEqual(1);
    for (const u of seen.users) expect(idleSection(u)).not.toContain('scale-dispatch');
    expect(missingScale(seen)).toBe(0);
    expect(seen.contracts.length).toBeGreaterThan(0);
  });

  test('REPAIR-OFF: the dispatch binding removed → the prompt shows scale-dispatch as an idle organ (RED)', async () => {
    const { seen } = await breachWalk(withoutDispatch());
    expect(seen.users.length).toBeGreaterThanOrEqual(1);
    expect(seen.users.some(u => idleSection(u).includes('scale-dispatch'))).toBe(true);
  });
});
