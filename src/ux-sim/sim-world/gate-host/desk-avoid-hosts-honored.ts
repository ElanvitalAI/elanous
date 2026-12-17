import { mkdtempSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { dispatchOnce, fileDeskStore, parseJobKinds, submit } from '../../../kit/gate-desk/index.js';
import { deskRoot } from '../../../kit/gate-desk/paths.js';
import { DEFAULT_HOSTS } from '../../../kit/resource-facts/defaults.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

const hosts = DEFAULT_HOSTS.filter((h) => h.roles.includes('gate')).map((h) => h.host);
const kinds = parseJobKinds(readFileSync(resolve(import.meta.dir, '../../../../graphs/policies/job-kinds.yaml'), 'utf8'));
const input = (avoid: string) => ({ kind: 'pregate-light', by: 'SIM', params: { pr: '1', head: 'abc', avoid_hosts: avoid } });
const dispatch = (store: ReturnType<typeof fileDeskStore>, nowMs: number) => dispatchOnce(store, kinds, {
  nowMs, runnerHost: hosts[1]!, alive: () => true, kill: () => {}, launch: () => 1,
  room: () => [{ host: hosts[0]!, free: 1 }], registryHosts: () => new Set(hosts),
});

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'DESK-AVOID-HARD', title: 'Avoided room remains queued', async run(ctx) {
    const store = fileDeskStore(mkdtempSync(join(ctx.universeRoot, 'desk-')));
    const job = submit(store, kinds, input(hosts[0]!), 0).job;
    const report = dispatch(store, 1);
    const actual = { launched: report.launched.length, status: store.read(job.key)?.status, reason: report.avoidOnlyRoom?.[0]?.why.startsWith('avoid-only-room') };
    ctx.recorder.event('gate.desk.avoid', actual);
    return actual.launched === 0 && actual.status === 'queued' && actual.reason === true ? { ok: true } : { ok: false, diff: JSON.stringify(actual) };
  } },
  { id: 'DESK-AVOID-UNION-ON-RESUBMIT', title: 'Resubmission preserves infra failures alongside the latest list', async run(ctx) {
    const store = fileDeskStore(mkdtempSync(join(ctx.universeRoot, 'desk-')));
    const first = input(hosts[0]!);
    submit(store, kinds, { ...first, params: { ...first.params, avoid_log: hosts[0]! } }, 0);
    const job = submit(store, kinds, input(hosts[1]!), 1).job;
    const actual = job.params.avoid_hosts;
    ctx.recorder.event('gate.desk.union', { actual });
    return actual === [hosts[1], hosts[0]].join(',') ? { ok: true } : { ok: false, diff: String(actual) };
  } },
  { id: 'DESK-AVOID-EVENT', title: 'Synthetic gate job is submitted in the isolated universe', async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'universe-'));
    const event = input(hosts[0]!);
    const cli = await simCli(['--test', '--config-dir', root, 'job', 'submit', '--kind', event.kind, '--by', event.by,
      '--param', `pr=${event.params.pr}`, '--param', `head=${event.params.head}`, '--param', `avoid_hosts=${event.params.avoid_hosts}`, '--json'],
    { stateRoot: root, configRoot: root, allowPaths: [['job', 'submit']] });
    if (cli.exitCode !== 0) return { ok: false, diff: cli.stderr };
    const store = fileDeskStore(deskRoot(root));
    const jobs = store.list();
    const report = dispatch(store, Date.now());
    const actual = { count: jobs.length, launched: report.launched.length, status: jobs[0] ? store.read(jobs[0].key)?.status : undefined };
    ctx.recorder.event('gate.job', actual);
    return actual.count === 1 && actual.launched === 0 && actual.status === 'queued' ? { ok: true } : { ok: false, diff: JSON.stringify(actual) };
  } },
];
