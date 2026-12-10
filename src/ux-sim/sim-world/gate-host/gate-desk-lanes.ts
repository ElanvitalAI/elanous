import { mkdtempSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { dispatchOnce, fileDeskStore, parseJobKinds, submit } from '../../../kit/gate-desk/index.js';
import { deskRoot } from '../../../kit/gate-desk/paths.js';
import { DEFAULT_HOSTS } from '../../../kit/resource-facts/defaults.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

const hosts = DEFAULT_HOSTS.filter((h) => h.roles.includes('gate')).map((h) => h.host);
const kinds = parseJobKinds(readFileSync(resolve(import.meta.dir, '../../../../graphs/policies/job-kinds.yaml'), 'utf8'));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GATE-DESK-LANES', title: 'Docs express and standard borrowing in the test universe',
  async run(ctx) {
    for (const lost of [false, true]) {
      const root = mkdtempSync(join(ctx.universeRoot, 'lanes-'));
      const store = fileDeskStore(deskRoot(root));
      for (let i = 0; i < 8; i++) submit(store, kinds, { kind: 'pregate-light', by: 'SIM', params: { pr: String(i + 1), head: 'heavy', changed_files: 'src/index.ts' } }, i);
      const cli = await simCli(['--test', '--config-dir', root, 'job', 'submit', '--kind', 'pregate-light', '--by', 'SIM', '--param', 'pr=9', '--param', 'head=docs', '--param', lost ? 'changed_files=docs/FAQ.md' : 'changed_files=src/ux-sim/sim-world/gate-host/gate-desk-lanes.ts\n', '--json'], { stateRoot: root, configRoot: root, allowPaths: [['job', 'submit']] });
      if (cli.exitCode !== 0) return { ok: false, diff: cli.stderr };
      const docs = store.list().find((job) => job.params.head === 'docs');
      const host = hosts[lost ? 1 : 0]!;
      const report = dispatchOnce(store, kinds, { nowMs: Date.now(), runnerHost: hosts[1]!, alive: () => true, kill: () => {}, launch: () => 1, room: () => [{ host, free: 1 }], registryHosts: () => new Set(hosts) });
      const events = readFileSync(join(store.root, 'events.jsonl'), 'utf8');
      const actual = { lost, selected: report.launched[0]?.key === docs?.key, host: report.launched[0]?.host, status: docs && store.read(docs.key)?.status, queued: store.list().filter((job) => job.status === 'queued').length, slot: events.includes(lost ? 'borrowed standard' : 'eligible changed_files') };
      ctx.recorder.event('gate.desk.lanes', actual);
      if (!actual.selected || actual.host !== host || actual.status !== 'running' || actual.queued !== 8 || !actual.slot) return { ok: false, diff: JSON.stringify(actual) };
    }
    const root = mkdtempSync(join(ctx.universeRoot, 'lanes-preserve-'));
    const store = fileDeskStore(deskRoot(root));
    const first = submit(store, kinds, { kind: 'pregate-light', by: 'SIM', params: { pr: '1', head: 'heavy', changed_files: 'src/index.ts' } }, 0).job;
    submit(store, kinds, { kind: 'pregate-light', by: 'SIM', params: { pr: '2', head: 'mixed', changed_files: 'docs/FAQ.md,src/index.ts' } }, 1);
    const report = dispatchOnce(store, kinds, { nowMs: 2, runnerHost: hosts[1]!, alive: () => true, kill: () => {}, launch: () => 1, room: () => [{ host: hosts[0]!, free: 1 }], registryHosts: () => new Set(hosts) });
    const preserved = report.launched[0]?.key === first.key;
    ctx.recorder.event('gate.desk.preserved', { preserved });
    if (!preserved) return { ok: false, diff: 'mixed change bypassed earlier heavy job' };
    const fairRoot = mkdtempSync(join(ctx.universeRoot, 'lanes-fair-'));
    const fairStore = fileDeskStore(deskRoot(fairRoot));
    const add = (pr: string, head: string, changed_files: string, now: number) => submit(fairStore, kinds, { kind: 'pregate-light', by: 'SIM', params: { pr, head, changed_files } }, now).job;
    const active = add('1', 'active', 'docs/FAQ.md', 0);
    const deps = { nowMs: 1, runnerHost: hosts[1]!, alive: () => true, kill: () => {}, launch: () => 1, room: () => [{ host: hosts[0]!, free: 1 }, { host: hosts[1]!, free: 1 }], registryHosts: () => new Set(hosts) };
    dispatchOnce(fairStore, kinds, deps);
    const heavy = add('2', 'heavy', 'src/index.ts', 2);
    let firstLaunched = '';
    for (let i = 0; i < 3; i++) {
      add(String(i + 3), `docs-${i}`, 'docs/FAQ.md', i + 3);
      const launched = dispatchOnce(fairStore, kinds, { ...deps, nowMs: i + 6 }).launched[0];
      if (i === 0) firstLaunched = launched?.key ?? '';
      if (launched && i < 2) fairStore.write({ ...fairStore.read(launched.key)!, status: 'done', endedAt: new Date(i + 6).toISOString() });
    }
    const progress = fairStore.read(active.key)?.slot === 'express' && firstLaunched === heavy.key && fairStore.read(heavy.key)?.status === 'done';
    ctx.recorder.event('gate.desk.fair', { progress, launched: firstLaunched });
    return progress ? { ok: true } : { ok: false, diff: 'new docs bypassed waiting heavy work while express was full' };
  },
}];
