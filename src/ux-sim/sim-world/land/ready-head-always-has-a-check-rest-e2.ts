// The land tick reads a shared GitHub inventory; only the network and clock are synthetic.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { readLandTickSnapshot, registerLandCommands } from '../../../cli/land-graph-cli.js';
import { fileDeskStore, parseJobKinds } from '../../../kit/gate-desk/index.js';
import { liveGhGovernorPolicy } from '../../../kit/gh-governor/index.js';
import { readOpenPrSnapshot, type SnapshotRun } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { rehomeDesk } from '../../../land-graph/land-desk.js';
import { tickLand, type LandDeps } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'READY-HEAD-ALWAYS-HAS-A-CHECK-REST-E2',
  title: 'Stale or unreadable PR inventory never requests checks',
  async run(ctx) {
    const policy = liveGhGovernorPolicy();
    if (!policy) return simWorldFailure('policy unavailable');
    const kinds = parseJobKinds(readFileSync(new URL('../../../../graphs/policies/job-kinds.yaml', import.meta.url), 'utf8'));
    const target = { slug: 'sim/ready-head-rest-e2', root: null };
    const head = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    let time = Date.parse('2026-12-23T00:00:00Z');
    const root = join(ctx.universeRoot, 'ready-head-rest-e2');
    const org = join(root, 'federation.yaml');
    mkdirSync(root, { recursive: true });
    writeFileSync(org, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
    const github = (args: string[]): SnapshotRun => {
      if (args[0] === 'pr' && args[1] === 'list') return { ok: true, exitCode: 0, stdout: JSON.stringify([{ number: 80001, headRefOid: head, headRefName: 'manual', baseRefName: 'main', isDraft: false, state: 'OPEN', title: 'manual', author: { login: 'human' }, body: '', labels: [] }]), stderr: '' };
      return { ok: true, exitCode: 0, stdout: JSON.stringify({ data: { repository: { p80001: { headRefOid: head, files: { nodes: [{ path: 'src/x.ts' }], pageInfo: { hasNextPage: false } } } } } }), stderr: '' };
    };
    const failures: string[] = [];
    for (const mode of ['fresh', 'stale', 'unread', 'expires'] as const) {
      const dir = join(root, mode);
      if (mode !== 'unread') readOpenPrSnapshot(target, { stateRoot: dir, now: () => time, policy, run: github, sleep: () => {} });
      let at = time + (mode === 'stale' ? (policy.snapshot.ttlSec + 1) * 1000 : 0);
      let firstRead = true;
      const store = fileDeskStore(join(dir, 'desk'), () => at);
      const rehome = rehomeDesk(store, kinds, 8, () => ({ stranded: false, why: 'no receipt' }), () => at);
      const inventory = (caller?: string) => readLandTickSnapshot(dir, {} as never, target, { cachedOnly: true, caller, now: () => at }).prs;
      const deps: LandDeps = {
        now: () => new Date(at), stateRoot: dir, mode: 'live', slots: 0, org: { path: org },
        listPrs: async caller => {
          const prs = inventory(caller);
          if (mode === 'expires' && firstRead) { firstRead = false; at = time + policy.snapshot.ttlSec * 1000; }
          return prs;
        }, prNow: async n => inventory().find(p => p.number === n) ?? null,
        receipt: () => null, olderReceiptHead: () => null, focused: () => 'unreadable', security: () => [],
        land: async () => ({ rc: 0, text: '' }), post: () => {}, record: () => {}, rehome,
      };
      const first = await tickLand(deps);
      const second = await tickLand(deps);
      const jobs = store.list().map(j => [j.kind, j.params.pr, j.params.head, j.status]);
      if (mode === 'fresh') {
        if (JSON.stringify(jobs) !== JSON.stringify([['pregate-light', '80001', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'queued']])) failures.push(`E1 fresh and repeat: ${JSON.stringify(jobs)}`);
      } else if (mode === 'expires') {
        if (jobs.length !== 0) failures.push(`C1 expiry during tick: expected no check requests, observed ${JSON.stringify(jobs)}`);
        if (!first.decisions.some(d => d.why.includes('No check requested: open pull request list'))) failures.push(`C1 expiry during tick: missing explanation: ${JSON.stringify(first.decisions)}`);
      } else {
        if (jobs.length !== 0) failures.push(`C1 ${mode}: expected no check requests, observed ${JSON.stringify(jobs)}`);
        // An aged list asks for no check (its heads may be old), and the look goes on with it. A list that cannot be read ends the look.
        const aged = mode === 'stale';
        if (aged && (first.skipped || first.error || !first.listIncomplete?.includes('open pull request list is stale') || !first.decisions.some(d => d.why.includes('No check requested: open pull request list')))) failures.push(`C1 stale: the look did not go on or did not say why: ${JSON.stringify({ skipped: first.skipped, error: first.error, said: first.listIncomplete, decisions: first.decisions })}`);
        if (!aged && (first.skipped !== 'gh-error' || !first.error?.includes('No check requested') || !first.error?.includes('open pull request list'))) failures.push(`C1 ${mode}: missing explanation: ${JSON.stringify({ skipped: first.skipped, error: first.error })}`);
        const last = JSON.parse(readFileSync(join(dir, 'land-graph', 'last-tick.json'), 'utf8'));
        if (aged ? !String(last.listIncomplete).includes('open pull request list is stale') : !String(last.lastSkipped?.why).includes('No check requested: open pull request list')) failures.push(`C1 ${mode}: persisted look missing explanation: ${JSON.stringify(last.lastSkipped)}`);
        for (const json of [false, true]) {
          const output: string[] = [];
          const log = console.log;
          try {
            console.log = (...args: unknown[]) => { output.push(args.join(' ')); };
            const cli = new Command();
            registerLandCommands(cli, () => deps);
            await cli.parseAsync(['land', 'graph', 'status', ...(json ? ['--json'] : [])], { from: 'user' });
          } finally { console.log = log; }
          const text = output.join('\n');
          if (!text.includes(aged ? 'open pull request list is stale or incomplete' : 'No check requested: open pull request list is stale or unavailable')) failures.push(`C1 ${mode}: ${json ? 'JSON' : 'visible status'} missing no-check reason: ${text}`);
        }
        if ((aged ? !!second.skipped : second.skipped !== 'gh-error') || store.list().length !== 0) failures.push(`U1 ${mode} repeated: ${JSON.stringify(second)}`);
      }
      ctx.recorder.event('inventory-check', { mode, jobs, skipped: first.skipped, error: first.error });
    }
    return failures.length ? simWorldFailure(failures.join('\n')) : { ok: true };
  },
}];
