import { existsSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { loadDoctor, observe } from '../../../kit/bottleneck-doctor/live.js';
import { dispatchOnce, fileDeskStore, finish, JOB_KIND_ZERO_SUCCESS, submit } from '../../../kit/gate-desk/index.js';
import { liveDispatch, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { deskRoot } from '../../../kit/gate-desk/paths.js';
import { loadIncidentPolicy, readIncidents } from '../../../kit/incident/index.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JOB-KIND-ZERO-SUCCESS-ALARM',
  title: 'A zero-success kind opens one alarm, survives infra requeue, and clears on its next success',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'desk-'));
    const kinds = loadJobKinds();
    const policy = loadIncidentPolicy().policy!;
    const alarm = kinds.desk.zeroSuccess!;
    const windowMs = alarm.windowMin * 60_000;
    const loaded = loadDoctor(), real = loaded.policy.probe_limits!.job_kind_zero_success!;
    // The product gives this reading five real seconds. Here ten runs share a server: on 12-29 a loaded one took longer, so nothing was stored and the next
    // reading was a new one (red on main too). The scene waits a minute; that the product still says five seconds is asked right here.
    if (real.timeout_ms !== 5_000) return { ok: false, diff: `The product's limit is ${real.timeout_ms} ms, not 5000` };
    const doctor = { ...loaded, policy: { ...loaded.policy, probe_limits: { ...loaded.policy.probe_limits, job_kind_zero_success: { ...real, timeout_ms: 60_000 } } } };
    const kind = 'land-facts';
    const key = `${JOB_KIND_ZERO_SUCCESS}:${kind}`;
    const owner = 'GATE-DESK';
    const hosts = ['a', 'b'].map(label => `sim-${ctx.seed}-${label}`);
    const by = 'SIM';
    const params = (pr: string) => ({ pr, head: 'synthetic-head', fp: 'synthetic-fingerprint' });
    const cli = await simCli(['--test', '--config-dir', root, 'job', 'submit', '--kind', kind, '--by', by, '--json',
      ...Object.entries(params('1')).flatMap(([name, value]) => ['--param', `${name}=${value}`])],
    { stateRoot: root, configRoot: root, allowPaths: [['job', 'submit']] });
    if (cli.exitCode !== 0) return { ok: false, diff: cli.stderr };
    let now = Date.now();
    const store = fileDeskStore(deskRoot(root), () => now);
    const first = store.list().find(job => job.kind === kind && job.by === by);
    if (!first) return { ok: false, diff: 'CLI submit did not write to the test universe' };
    const boundary = { room: () => [], launch: () => null };
    const reasons = ['infra invalid-commit', 'infra checkout-failed'];
    const cases = () => readIncidents({ stateRoot: root, policy }).filter(row => row.key.startsWith(JOB_KIND_ZERO_SUCCESS));
    const mailPath = join(root, 'msg', 'messages.db');
    const mail = () => {
      if (!existsSync(mailPath)) return [];
      const ledger = openMsgStore(mailPath);
      try { return ledger.list(owner, 0, 100, { includeAcked: true }).filter(row => row.body.includes(key)); }
      finally { ledger.close(); }
    };
    const doctorInput = async () => {
      const facts = await observe(root, now, doctor, { idle: async () => null, env: {} as NodeJS.ProcessEnv });
      const input = facts.risk.sources.job_kind_zero_success?.raw;
      return input ? JSON.parse(input) as { kind: string; owner: string; detail: string; evidence?: unknown }[] : [];
    };
    const dispatch = () => liveDispatch(root, ++now, boundary);
    const run = (jobKey: string, successful: boolean, position: number) => {
      const host = hosts[position % hosts.length]!;
      const launched = dispatchOnce(store, kinds, {
        nowMs: ++now, runnerHost: host, room: () => [{ host, free: 1 }], held: job => job.key === jobKey ? null : 'fixture: separate attempt',
        registryHosts: () => new Set([host]), launch: () => 1, alive: () => true, kill: () => {},
      });
      if (launched.launched.length !== 1 || launched.launched[0]?.key !== jobKey) throw new Error(`Expected launch of ${jobKey}`);
      const attempt = store.read(jobKey)!.attempt;
      finish(store, jobKey, attempt, successful ? { rc: 0 } : { rc: null, failed: true, why: reasons[position % reasons.length] }, ++now);
      const pass = dispatch();
      if (!successful && !pass.infraRequeued?.some(row => row.key === jobKey)) throw new Error(`Expected infra requeue of ${jobKey}`);
    };
    let pr = 1;
    const newJob = (otherKind = kind) => submit(store, kinds, { kind: otherKind, by, params: params(String(++pr)) }, ++now).job.key;

    // E1: a failure ages out. N-1 fresh failures and an unrelated successful kind do not open a case.
    run(first.key, false, 0);
    now += windowMs;
    run(newJob('pregate-light'), true, 0);
    for (let n = 0; n < alarm.minRuns - 1; n++) run(newJob(), false, n);
    const underThreshold = { cases: cases().length, mail: mail().length, doctor: (await doctorInput()).length };
    ctx.recorder.event('gate.desk.zero-success.below-threshold', underThreshold);
    if (Object.values(underThreshold).some(Boolean)) return { ok: false, diff: JSON.stringify(underThreshold) };

    run(newJob(), false, alarm.minRuns - 1);
    dispatch();
    const [opened] = cases();
    // #46225 caches successful probe reads. The previous empty reading remains
    // valid until its TTL; a later tick must then see the incident ledger.
    if ((await doctorInput()).length !== 0) return { ok: false, diff: 'Probe ignored its fresh cache' };
    now += doctor.policy.probe_limits!.job_kind_zero_success!.ttl_min * 60_000 + 1;
    const input = await doctorInput();
    const openedEvidence = { cases: cases().length, rows: opened?.history.length, mail: mail().length, doctor: input.length, detail: opened?.meta.detail };
    const counts = opened?.meta.evidence;
    const groups = [counts?.hosts, counts?.reasons];
    ctx.recorder.event('gate.desk.zero-success.opened', openedEvidence);
    if (openedEvidence.cases !== 1 || openedEvidence.rows !== 1 || openedEvidence.mail !== 1 || openedEvidence.doctor !== 1 ||
        opened?.key !== key || opened.owner !== owner || input[0]?.kind !== kind || input[0].owner !== owner ||
        input[0].detail !== opened.meta.detail || JSON.stringify(input[0].evidence) !== JSON.stringify(counts) ||
        counts?.failed !== alarm.minRuns || groups.some(group => !group || typeof group !== 'object' ||
          Object.values(group).reduce((sum, count) => sum + count, 0) !== alarm.minRuns) || !hosts.every(host => opened.meta.detail.includes(host)) ||
        !reasons.every(why => opened.meta.detail.includes(why))) {
      return { ok: false, diff: JSON.stringify(openedEvidence) };
    }

    // Aging out all failures or a different kind's success cannot clear the active case.
    now += windowMs;
    run(newJob('pregate-light'), true, 0);
    if (cases()[0]?.state !== 'detected') return { ok: false, diff: 'Alarm cleared before its own kind succeeded' };
    run(newJob(), true, 0);
    // E1: even N failures do not raise an alarm while a same-kind success remains in the window.
    for (let n = 0; n < alarm.minRuns; n++) run(newJob(), false, n);
    const recovered = { state: cases()[0]?.state, rows: cases()[0]?.history.length, mail: mail().length, doctor: (await doctorInput()).length };
    ctx.recorder.event('gate.desk.zero-success.recovered', recovered);
    return recovered.state === 'resolved' && recovered.rows === 2 && recovered.mail === 1 && recovered.doctor === 0
      ? { ok: true } : { ok: false, diff: JSON.stringify(recovered) };
  },
}];
