// POD-SECRET-GOES-WITH-ITS-JOB: the process that launched a Pod command dies at any step before it can clean up. The cluster ends the Job, and the
// credential Secret goes with it.
import { join } from 'node:path';
import { runPodCommand } from '../../../task-orchestrator/surfaces/pod-command-job.js';
import type { SimWorldScenario } from '../types.js';

/** What this scene needs of a cluster: apply, create, read, delete, and Kubernetes' own rule that an owned object ends with its owner.
 *  `diesAfter` = how many calls the launcher lives through (null = it lives). */
function cluster(diesAfter: number | null, refuseSecret = false) {
  const jobs = new Map<string, string>();
  const secrets = new Map<string, { owner: string | null; labels: Record<string, string>; data: unknown }>();
  let calls = 0, reads = 0;
  const ok = (stdout = '') => ({ status: 0, stdout, stderr: '' });
  const collect = () => { for (const [name, s] of secrets) if (s.owner && ![...jobs.values()].includes(s.owner)) secrets.delete(name); };
  const kubectl = (args: readonly string[], input?: string) => {
    if (diesAfter !== null && calls >= diesAfter) throw new Error('the launcher is gone');
    calls += 1;
    const a = args[0] === '-n' ? args.slice(2) : [...args];
    if (a[0] === 'apply' || a[0] === 'create') {
      const doc = JSON.parse(input!) as { kind: string; data?: unknown; stringData?: unknown; metadata: { name: string; labels: Record<string, string>; ownerReferences?: { uid: string }[] } };
      if (doc.kind === 'Job') jobs.set(doc.metadata.name, '00000000-0000-4000-8000-000000000001');
      if (doc.kind === 'Secret') {
        if (refuseSecret) return { status: 1, stdout: '', stderr: 'secret refused' };
        if (a[0] === 'create' && secrets.has(doc.metadata.name)) return { status: 1, stdout: '', stderr: `secrets "${doc.metadata.name}" already exists` };
        secrets.set(doc.metadata.name, { owner: doc.metadata.ownerReferences?.[0]?.uid ?? null, labels: doc.metadata.labels, data: doc.stringData ?? doc.data });
      }
    }
    if (a[0] === 'get' && a[1] === 'job') {
      if (a.at(-1)!.includes('uid')) return ok(jobs.get(a[2]!));
      reads += 1;
      return ok(reads > 1 ? 'Complete' : '');
    }
    if (a[0] === 'patch' && a[1] === 'secret') for (const [name, s] of secrets) if (a.includes(name) || a.includes('--all')) s.owner = 'patched';
    if (a[0] === 'delete') {
      const by = a.indexOf('-l'), want = by < 0 ? [] : a[by + 1]!.split(',').map(x => x.split('='));
      const picked = (name: string, labels: Record<string, string>) => by < 0 ? a.includes('--all') || a.includes(name) : want.every(([k, v]) => labels[k!] === v);
      if (a[1] === 'secret') for (const [name, s] of secrets) if (picked(name, s.labels)) secrets.delete(name);
      if (a[1] === 'job') { for (const name of jobs.keys()) if (by < 0 ? picked(name, {}) : want.some(([k, v]) => k === 'elanous.job' && v === name)) jobs.delete(name); collect(); }
    }
    return ok();
  };
  // Secrets that were there before this launch: no owner, the labels their own launches gave them, some with the short label set of older builds
  const old = [
    ['gate-11111111-1111-4111-8111-111111111111-creds', { 'elanous.job': 'gate-11111111-1111-4111-8111-111111111111', 'elanous.launch': 'aaaaaaaaaaaa' }],
    ['si-cmd-old1-bbbbbbbb-creds', { 'elanous.job': 'si-cmd-old1-bbbbbbbb' }],
    ['si-task-old2-creds', {}],
  ] as const;
  for (const [name, labels] of old) secrets.set(name, { owner: null, labels, data: 'old' });
  const isOld = (name: string) => old.some(([n]) => n === name);
  return {
    kubectl, calls: () => calls, jobs: () => jobs.size,
    /** the credential Secrets this launch made */
    secrets: () => [...secrets.keys()].filter(n => !isOld(n)).length,
    /** the ones that were there before and are exactly as they were */
    oldAsTheyWere: () => old.filter(([n, labels]) => { const s = secrets.get(n); return s?.owner === null && s.labels === labels && s.data === 'old'; }).length,
    endJobs: () => { jobs.clear(); collect(); },
  };
}

const launch = async (artifactsRoot: string, diesAfter: number | null, refuseSecret = false, name?: string) => {
  const c = cluster(diesAfter, refuseSecret);
  const end = await runPodCommand({
    ...(name ? { name } : {}), command: ['true'], clone: true, ghToken: () => 'sim-only', kubectl: c.kubectl, sleep: async () => {}, env: { NODE_ENV: 'test' },
    configHostMirror: () => undefined, artifactsRoot, readGitHead: () => null, imageCommit: null,
    provenance: { actorKind: 'seat', actor: 'OP', kind: 'command', run: 'sim-run-12345678', phase: 'exec', requestedAt: '2026-12-23T03:00:00Z' },
  }).then(r => `exit ${r.exitCode}`, e => String((e as Error).message));
  const held = c.secrets(), jobs = c.jobs();
  c.endJobs();
  return { end, calls: c.calls(), jobs, held, left: c.secrets(), old: c.oldAsTheyWere() };
};
/** One whole run, one whose Secret is refused, and one for each call after which the launcher can die. */
async function everyEnd(universeRoot: string) {
  const root = join(universeRoot, 'pods');
  const finished = await launch(root, null), refused = await launch(root, null, true), died = [];
  for (let n = 0; n < finished.calls; n += 1) died.push(await launch(root, n));
  return { finished, refused, died };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'POD-SECRET-GOES-WITH-ITS-JOB',
  title: 'A Pod command whose launcher died leaves no credential Secret in the cluster',
  async run({ universeRoot, recorder }) {
    const { finished, refused, died } = await everyEnd(universeRoot);
    recorder.event('pod.secrets', { finished, refused, died });
    const good = finished.end === 'exit 0' && finished.held === 0
      && refused.end === 'secret refused' && refused.jobs === 0 && refused.held === 0
      && died.some(d => d.held === 1) && died.every(d => d.end === 'the launcher is gone' || d.end === 'exit 0') && died.every(d => d.left === 0);
    return good ? { ok: true } : { ok: false, diff: JSON.stringify({ finished, refused, died }) };
  },
}, {
  // crown, 12-23: the Secrets left by earlier launches stay as they are
  id: 'POD-SECRET-OLD-ONES-STAY',
  title: 'A Pod command neither deletes nor changes the credential Secrets of earlier launches',
  async run({ universeRoot, recorder }) {
    const { finished, refused, died } = await everyEnd(universeRoot);
    // a launch that is given the very name of an old one is refused and leaves its Secret alone
    const sameName = await launch(join(universeRoot, 'pods'), null, false, 'si-cmd-old1-bbbbbbbb');
    const kept = [finished, refused, ...died, sameName].map(d => d.old);
    recorder.event('pod.old-secrets', { finished: finished.end, sameName: sameName.end, runs: kept.length, kept });
    return finished.end === 'exit 0' && sameName.end.includes('already exists') && sameName.jobs === 0 && kept.every(n => n === 3) ? { ok: true } : { ok: false, diff: JSON.stringify({ finished, sameName, kept }) };
  },
}];
