import { mkdirSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, liveDispatch, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { DEFAULT_HOSTS } from '../../../kit/resource-facts/defaults.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/index.js';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

const hosts = DEFAULT_HOSTS.filter((h) => h.roles.includes('test')).map((h) => h.host);
const [unsupported, supported] = hosts;
const capability = 'capability:userns';

// HEAL measurements must agree with the current readiness row. A tag alone grants nothing.
export function usernsEvidence(ok: boolean) {
  const at = new Date().toISOString();
  return {
    factsAt: at, ncpu: 8, load1: 1, memAvailGb: 64,
    tags: [ok ? capability : 'capability:no-userns'],
    readiness: { at, verdict: 'ready', passed: ['base', 'root_disk', 'unheld', 'tailnet_name', 'gate_mirror', ...(ok ? ['userns'] : [])], failed: ok ? [] : ['userns'] },
    capability: { userns: { ok, at, last_pass: ok ? at : null, probe: 'probeUserns', detail: ok ? 'passed' : 'unavailable' } },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIM-ISOLATION-CAPABILITY-ROUTING',
  title: 'Simulation jobs require a confirmed host namespace capability',
  async run(ctx) {
    const root = ctx.universeRoot;
    const saved = { ...process.env };
    const actual: Record<string, unknown> = {};
    try {
      process.env.RESOURCE_FACTS_POLICY = join(root, 'host-policy.json');
      process.env.RESOURCE_FACTS_LEDGER = join(root, 'empty-ledger.jsonl');
      process.env.ELANOUS_PHASE_OFF = '1';
      process.env.ELANOUS_STATE_DIR = root;
      const setFacts = (hasSupport: boolean) => {
        writeFileSync(process.env.RESOURCE_FACTS_POLICY!, '{}');
        recordWorldEvents([unsupported!, supported!].map((host) => ({ event: 'world-actor' as const, at: new Date().toISOString(), by: 'loop:heal/readiness', actor: {
          id: `host:${host}`, kind: 'host' as const, mode: 'owner' as const, registered: true, host, owner: 'RES',
          meta: { roles: ['test'], health: 'healthy', registryHealth: 'ready',
            ...(host === unsupported || hasSupport ? usernsEvidence(host === supported) : { tags: [capability] }) },
        } })), process.env.RESOURCE_FACTS_LEDGER!);
        resetResourceFactsCache();
      };
      const kinds = loadJobKinds();
      const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
      // A test-only host cannot lend pregate or hand slots to the judge fleet.
      const run = (state: string, room: string[]) => liveDispatch(state, Date.now(), {
        room: lane => lane === 'test-run' ? room.map((host) => ({ host, free: 1 })) : [],
        launch: () => process.pid,
      });
      setFacts(false);
      const cliRoot = join(root, 'cli'); mkdirSync(cliRoot, { recursive: true });
      const cli = await simCli(['--test', '--config-dir', cliRoot, 'job', 'submit', '--kind', 'sim-scene', '--by', 'SIM', '--param', 'world=graph', '--param', 'scene=SIM-ISOLATION-CAPABILITY-ROUTING', '--param', 'pr=1', '--param', `head=${head}`, '--json'],
        { mode: 'spawn', stateRoot: cliRoot, configRoot: cliRoot, allowPaths: [['job', 'submit']] });
      const cliStore = liveDeskStore(cliRoot);
      const before = cliStore.list()[0];
      const first = run(cliRoot, [unsupported!]);
      const second = run(cliRoot, [unsupported!]);
      const after = before && cliStore.read(before.key);
      actual.universe = { exit: cli.exitCode, launched: first.launched.length + second.launched.length, status: after?.status, attempt: after?.attempt, infraAttempts: after?.infraAttempts ?? 0, unchanged: before?.attempt === after?.attempt && before?.infraAttempts === after?.infraAttempts, why: first.capabilityWaiting?.[0]?.why };
      const e4State = join(root, 'e4-wait');
      const e4Store = liveDeskStore(e4State);
      const e4Before = submit(e4Store, kinds, { kind: 'e4-evidence', by: 'SIM', params: { cell: 'SIM', build: 'example' } }, Date.now()).job;
      const e4Report = run(e4State, [unsupported!]);
      const e4Again = run(e4State, [unsupported!]);
      const e4After = e4Store.read(e4Before.key);
      actual.e4Wait = { launches: e4Report.launched.length + e4Again.launched.length, status: e4After?.status, attempt: e4After?.attempt === e4Before.attempt, infra: e4After?.infraAttempts === e4Before.infraAttempts };
      for (const kind of ['sim-scene', 'e4-evidence']) {
        const unknownState = join(root, `unknown-${kind}`);
        const unknownStore = liveDeskStore(unknownState);
        const params: Record<string, string> = kind === 'sim-scene' ? { world: 'graph', scene: 'SIM-ISOLATION-CAPABILITY-ROUTING', pr: '1', head } : { cell: 'SIM', build: 'unknown' };
        const unknown = submit(unknownStore, kinds, { kind, by: 'SIM', params }, Date.now()).job;
        const unknownReport = run(unknownState, [hosts[2]!]);
        const after = unknownStore.read(unknown.key);
        actual[`unknown-${kind}`] = { launched: unknownReport.launched.length, status: after?.status, attempt: after?.attempt === unknown.attempt, infra: after?.infraAttempts === unknown.infraAttempts };
      }
      setFacts(true);
      const mixed = run(cliRoot, [unsupported!, supported!]);
      actual.mixed = mixed.launched.map((x) => x.host);
      const onlyState = join(root, 'sim-supported');
      const onlyStore = liveDeskStore(onlyState);
      submit(onlyStore, kinds, { kind: 'sim-scene', by: 'SIM', params: { world: 'graph', scene: 'SIM-ISOLATION-CAPABILITY-ROUTING', pr: '1', head } }, Date.now());
      actual.simSupported = run(onlyState, [supported!]).launched.map((x) => x.host);
      for (const kind of ['e4-evidence', 'pr-facts']) {
        const state = join(root, kind); const store = liveDeskStore(state);
        const params: Record<string, string> = kind === 'e4-evidence' ? { cell: 'SIM', build: 'example' } : { pr: '1', head: 'example', old: 'example', policy: 'example' };
        submit(store, kinds, { kind, by: 'SIM', params }, Date.now());
        const report = run(state, kind === 'e4-evidence' ? [unsupported!, supported!] : [unsupported!]);
        actual[kind] = report.launched.map((x) => x.host);
      }
      ctx.recorder.event('gate.capability-routing', actual);
      const universe = actual.universe as { exit: number; launched: number; status?: string; unchanged: boolean; why?: string };
      const ok = universe.exit === 0 && universe.launched === 0 && universe.status === 'queued' && universe.unchanged && !!universe.why?.includes(capability)
        && JSON.stringify(actual.e4Wait) === JSON.stringify({ launches: 0, status: 'queued', attempt: true, infra: true })
        && JSON.stringify(actual['unknown-sim-scene']) === JSON.stringify({ launched: 0, status: 'queued', attempt: true, infra: true })
        && JSON.stringify(actual['unknown-e4-evidence']) === JSON.stringify({ launched: 0, status: 'queued', attempt: true, infra: true })
        && JSON.stringify(actual.simSupported) === JSON.stringify([supported])
        && JSON.stringify(actual.mixed) === JSON.stringify([supported]) && JSON.stringify(actual['e4-evidence']) === JSON.stringify([supported]) && JSON.stringify(actual['pr-facts']) === JSON.stringify([unsupported]);
      return ok ? { ok: true } : { ok: false, diff: JSON.stringify(actual) };
    } finally {
      for (const key of ['RESOURCE_FACTS_POLICY', 'RESOURCE_FACTS_LEDGER', 'ELANOUS_PHASE_OFF', 'ELANOUS_STATE_DIR']) {
        if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key];
      }
      resetResourceFactsCache();
    }
  },
}];
