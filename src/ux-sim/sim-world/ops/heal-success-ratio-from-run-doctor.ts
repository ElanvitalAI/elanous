// Exercise the shipped run-doctor tick and the read-only loop view command in an isolated universe.
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { readHandStallPolicy, type HandView } from '../../../kit/hand-stall/index.js';
import { triagePolicy } from '../../../kit/stall-elan/triage-policy.js';
import { createBody, type RunDoctorDeps } from '../../../loop-agent/bodies/run-doctor.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent, type AgentPorts } from '../../../loop-agent/runtime.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HEAL-SUCCESS-RATIO-FROM-RUN-DOCTOR',
  title: 'Run-doctor tick to loop view heal success ratio',
  async run(ctx) {
    const root = ctx.universeRoot;
    const card = loadCard('run-doctor');
    const memory = fileAgentMemory(root, card.id, card.supervisor);
    memory.setLevel('live', 'TEST', 'isolated doctor tick');
    const ports: AgentPorts = { memory, post: () => 1, beat: () => {}, speak: () => {}, llm: null };
    let views: HandView[] = [];
    let refuse = false;
    const releases: string[] = [];
    const posts: string[] = [];
    const deps: RunDoctorDeps = {
      redGates: () => [], greens: () => new Map(), failedRuns: () => [], hosts: () => [], inflight: () => false,
      diagnoses: () => [], writeDiagnosis: () => {}, recordRunVisit: () => {}, retries: () => [],
      retry: () => ({ ok: false, line: 'unexpected retry' }), recordRetry: () => {},
      handStall: {
        policy: () => readHandStallPolicy(), views: async () => views,
        recheck: async () => ({ ok: false, why: 'unexpected approval' }),
        approve: async () => ({ ok: false, line: 'unexpected approval' }),
        post: (_key, to) => { posts.push(to); return refuse && to === 'GUARDIAN' ? false : 1; },
        record: () => {},
        reap: (_root, _since, _text, post) => ({
          hub: root, paths: () => [], mail: [], post,
          nudge: async () => { throw Error('unexpected nudge'); },
          close: async () => { throw Error('unexpected close'); },
          release: (_seat, cell) => { releases.push(cell); },
        }),
      },
    };
    const body = createBody({ stateRoot: root, card }, deps);
    const tp = triagePolicy();
    const period = tp.period_min! * 60_000;
    const start = Math.floor(Date.parse('2026-12-22T09:00:00Z') / period) * period;
    const hand = (id: string, extra: Partial<HandView> = {}): HandView => ({ seat: `HAND-${id}`, address: id, ledger: { heldCells: [id] }, ...extra });
    const tick = async (at: number, next: HandView[]) => {
      views = next;
      const report = await tickAgent(card, body, ports, new Date(at));
      if (report.error || report.level !== 'live') throw Error(`Doctor tick expected live without error, observed ${JSON.stringify({ level: report.level, error: report.error })}.`);
    };
    const row = () => {
      const cli = spawnElanousSync(['loop', 'view', 'run-doctor', '--json', '--state-root', root], {
        stateDir: root, encoding: 'utf8', env: { ...process.env, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit', HOME: root }, timeout: 30000,
      });
      if (cli.status !== 0) throw Error(`Loop view command expected exit 0, observed ${cli.status}: ${String(cli.stderr ?? cli.error ?? '').trim()}.`);
      const snapshot = JSON.parse(String(cli.stdout));
      return snapshot.kpis.find((k: { line: string }) => k.line.startsWith('heal_success_ratio '));
    };
    const check = (label: string, value: string, ok: boolean | null) => {
      const got = row();
      if (!got || got.ok !== ok || !got.line.includes(`heal_success_ratio ${value} ratio`))
        throw Error(`${label} expected heal_success_ratio ${value} ratio with verdict ${ok}, observed ${JSON.stringify(got ?? null)}.`);
      ctx.recorder.event(`kpi.${label}`, { line: got.line, ok: got.ok });
    };
    await tick(start, []);
    check('empty', '?', null);
    refuse = true;
    await tick(start + period, [
      hand('SUCCESS', { claims: [{ cell: 'keep', priority: 'P0' }, { cell: 'release', priority: 'P2' }] }),
      hand('FAILED', { screen: 'rate-limited' }),
    ]);
    if (JSON.stringify(releases) !== JSON.stringify(['release']) || !posts.includes('GUARDIAN'))
      throw Error(`Mixed tick expected release ["release"] and GUARDIAN handoff, observed releases ${JSON.stringify(releases)} and posts ${JSON.stringify(posts)}.`);
    check('mixed', '0.5', false);
    refuse = false;
    const retryAt = start + 2 * period + tp.backoff_min! * 60_000;
    await tick(retryAt, [hand('FAILED', { screen: 'rate-limited' })]);
    await tick(retryAt + period, [hand('FAILED', { progress: retryAt + 1 })]);
    check('recovered', '1', true);
    ctx.recorder.event('simkit.metric', { tasks: 3, completed: 3, hints: 0, calls: 4 });
    return { ok: true };
  },
}];
