import { mkdirSync, writeFileSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { gitAt } from '../../../git-fs/smart-run.js';
import { runSelfReviewCliCommand, type SelfReviewCliDeps } from '../../../agent-substrate/self-review-cli.js';
import { tierModel } from '../../../llm/model-defaults.js';
import { placeSelfReview, loadReviewPlacementPolicy, type PlacementRunDeps } from '../../../agent-substrate/review-placement.js';
import type { SimWorldScenario } from '../types.js';
function makeReviewDeps(opts: {
  prNum: number;
  head: string;
  base: string;
  throwOnTitleBody?: boolean;
  onClaimCheck?: () => boolean;
}): { deps: SelfReviewCliDeps; reviewCalls: () => number } {
  let clock = 1_000;
  let calls = 0;
  const model = tierModel('best', 'openai-codex');
  const deps: SelfReviewCliDeps = {
    gh: (args) => {
      if (args[1] === 'diff' || (args[0] === 'api' && (args[1] ?? '').includes('/compare/'))) {
        return { status: 0, stdout: 'diff --git a/x b/x\n+1\n', stderr: '' };
      }
      // PLACED-REVIEW-CARRIES-PR-FACTS (#56137): a placed body may only read PR facts over REST
      // (repos/{owner}/{repo}/pulls/<pr>). The remote host serves that object so the head
      // confirmation survives; local reviews keep the GraphQL shape below.
      if (args[0] === 'api' && /\/pulls\/\d+$/.test(args[1] ?? '') && process.env.ELANOUS_REVIEW_PLACED === '1') {
        return { status: 0, stdout: JSON.stringify({
          number: opts.prNum, title: `PR #${opts.prNum}`, body: '', state: 'OPEN', merged: false,
          merge_commit_sha: null, html_url: `https://github.com/joosung80/elanous-agent/pull/${opts.prNum}`,
          head: { sha: opts.head, ref: `feature/pr-${opts.prNum}`, repo: { name: 'elanous-agent', full_name: 'joosung80/elanous-agent', owner: { login: 'joosung80' } } },
          base: { sha: opts.base, ref: 'main', repo: { full_name: 'joosung80/elanous-agent' } },
        }), stderr: '' };
      }
      const jsonIdx = args.indexOf('--json');
      const rawFields = jsonIdx >= 0 ? (args[jsonIdx + 1] ?? '').split(',').map((f) => f.trim()).filter(Boolean) : [];
      if (opts.throwOnTitleBody && rawFields.join(',') === 'title,body') {
        if (opts.onClaimCheck && !opts.onClaimCheck()) {
          throw new Error('expected active cap-override claim before interruption');
        }
        throw new Error('synthetic interrupted extra re-review');
      }
      const full: Record<string, unknown> = {
        title: `PR #${opts.prNum}`,
        body: '',
        headRefOid: opts.head, isCrossRepository: false,
        headRefName: `feature/pr-${opts.prNum}`,
        baseRefName: 'main',
        baseRefOid: opts.base,
        headRepositoryOwner: { login: 'joosung80' },
        headRepository: { name: 'elanous-agent' },
        url: `https://github.com/joosung80/elanous-agent/pull/${opts.prNum}`,
      };
      const picked: Record<string, unknown> = {};
      for (const f of rawFields) if (f in full) picked[f] = full[f]!;
      return { status: 0, stdout: JSON.stringify(picked), stderr: '' };
    },
    reviewPullRequest: async (_input, llm) => {
      calls += 1;
      await llm('prompt');
      return { verdict: 'pass', mustFix: [], shouldFix: [], requirements: ['DELTA-FINDING 1: FIXED'], reviewed: true };
    },
    renderReview: () => 'rendered',
    makeApiLlm: (model, options) => async () => {
      options?.onResolved?.('fake-api', model);
      return 'api';
    },
    makeAcpLlm: (acpOpts) => async () => {
      acpOpts.onResolved?.(`acp:${acpOpts.backend}`, acpOpts.model ?? acpOpts.backend);
      return 'acp';
    },
    registerSink: async () => {},
    log: () => {},
    info: () => {},
    error: () => {},
    print: () => {},
    now: () => (clock += 25),
    envModel: () => model,
    lookupPrGoalAcceptance: () => ({ goalLoaded: false, acceptanceChars: 0 }),
  };
  return { deps, reviewCalls: () => calls };
}


export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-REVIEW-RESHOP-GUARD-PROOF', title: 'Full re-review cannot shop a valid failure',
  async run(ctx) {
    const root = ctx.universeRoot; const repo = join(root, 'repo'); mkdirSync(repo, { recursive: true });
    const git = gitAt(repo);
    const must = (args: string[]) => { const r = git(args); if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`); return r.stdout.trim(); };
    must(['init', '-b', 'main']); must(['config', 'user.email', 'sim@example.com']); must(['config', 'user.name', 'Sim']);
    writeFileSync(join(repo, 'base'), 'base'); must(['add', '.']); must(['commit', '-m', 'base']);
    must(['checkout', '-b', 'feature']); const heads: string[] = [];
    for (let i = 0; i < 5; i++) { writeFileSync(join(repo, 'feature'), `version ${i}\n`); must(['add', '.']); must(['commit', '-m', `change ${i}`]); heads.push(must(['rev-parse', 'HEAD'])); }
    must(['checkout', 'main']); writeFileSync(join(repo, 'main'), 'main'); must(['add', '.']); must(['commit', '-m', 'main']);
    const base = must(['rev-parse', 'HEAD']); must(['update-ref', 'refs/remotes/origin/main', base]);
    must(['checkout', 'feature']); must(['merge', '--no-edit', 'main']); const merged = must(['rev-parse', 'HEAD']);
    writeFileSync(join(repo, 'feature'), 'new own change\n'); must(['add', '.']); must(['commit', '-m', 'new change']); const changed = must(['rev-parse', 'HEAD']);
    const oldState = process.env.ELANOUS_STATE_DIR, oldTraffic = process.env.ELANOUS_TRAFFIC_SIGNAL;
    const oldPlaced = process.env.ELANOUS_REVIEW_PLACED, oldAllow = process.env.ELANOUS_REVIEW_OVERCAP_ALLOW;
    const state = join(root, 'state'); const dir = join(state, 'review-results'); mkdirSync(dir, { recursive: true });
    process.env.ELANOUS_STATE_DIR = state; process.env.ELANOUS_TRAFFIC_SIGNAL = join(state, 'traffic.json');
    try {
      const seed = (pr: number, scope: string) => {
        heads.forEach((head, i) => writeFileSync(join(dir, `prior-${pr}-${head.slice(0,12)}.json`), JSON.stringify({ pr: String(pr), headCommit: head, reviewed: true, reviewedAt: i + 1, verdict: i === 4 ? 'fail' : 'pass', mustFix: i === 4 ? ['defect'] : [], reviewInputChars: 100, reviewDurationMs: 100, reviewedDiffScope: scope })));
      };
      const invoke = async (pr: number, head: string, allow = false, identityUnreadable = false, interrupt = false, beforeReview?: () => Promise<void>) => {
        const h = makeReviewDeps({ prNum: pr, head, base, throwOnTitleBody: interrupt });
        if (beforeReview) { const review = h.deps.reviewPullRequest; h.deps.reviewPullRequest = async (input, llm) => { await beforeReview(); return review(input, llm); }; } h.deps.git = (args, timeout) => args[0] === 'ls-remote' ? { status: 0, stdout: `${head}\t${args[2]}\n`, stderr: '' } : git(args, timeout === undefined ? {} : { timeoutMs: timeout });
        h.deps.reviewGitRun = identityUnreadable ? () => ({ status: 1, stdout: '', stderr: 'identity read failed' }) : git;
        const result = await runSelfReviewCliCommand([String(pr)], { intent: 'proof', reviewerMix: null, json: true, full: true, ...(allow ? { overCapReason: 'OP authorized' } : {}) }, h.deps);
        return { result, calls: h.reviewCalls() };
      };
      seed(7001, 'pr-own');
      const denied = await invoke(7001, merged);
      if (denied.result.results[0]?.refusal !== 'waiver-needed' || denied.calls !== 0) return { ok: false, reason: 'C1 valid fail escaped cap', diff: JSON.stringify(denied) };
      writeFileSync(process.env.ELANOUS_TRAFFIC_SIGNAL, JSON.stringify({ reviewOverCapAllow: [7001] }));
      const allowed = await invoke(7001, merged, true);
      const saved = readdirSync(dir).some(n => { try { const r = JSON.parse(readFileSync(join(dir,n), 'utf8')); return r.pr === '7001' && r.headCommit === merged && r.verdict === 'pass' && r.reviewed === true; } catch { return false; } });
      if (allowed.calls !== 1 || allowed.result.failed !== 0 || !saved) return { ok: false, reason: 'U1 authorized review not saved', diff: JSON.stringify({allowed,saved}) };
      seed(7002, 'beyond-own'); const undetermined = await invoke(7002, merged);
      seed(7003, 'pr-own'); const newChange = await invoke(7003, changed);
      seed(7004, 'pr-own'); const unreadable = await invoke(7004, merged, false, true);
      if (undetermined.calls !== 1 || undetermined.result.failed !== 0 || newChange.result.results[0]?.refusal !== 'waiver-needed' || unreadable.result.results[0]?.refusal !== 'waiver-needed' || unreadable.calls !== 0) return { ok: false, reason: 'E1 or unreadable identity failed', diff: JSON.stringify({undetermined,newChange,unreadable}) };
      // A remotely placed body must use HQ's forwarded allowlist, not its local traffic file.
      seed(7005, 'pr-own');
      writeFileSync(process.env.ELANOUS_TRAFFIC_SIGNAL, JSON.stringify({ reviewOverCapAllow: [7005] }));
      let remoteResult: Awaited<ReturnType<typeof invoke>> | undefined;
      let allowance = false;
      const placement: PlacementRunDeps = {
        ssh: async (_host, command) => {
          // A placed review counts only when its ledger rows came back (REVIEW-PLACEMENT-OUTBOX-RC-FU): the server hands them over.
          if (!command.includes(' self review ')) return command.includes('tar -cf -') ? { rc: 0, stdout: Buffer.from('rows') } : { rc: 0 };
          const forwarded = /ELANOUS_REVIEW_OVERCAP_ALLOW='([^']*)'/.exec(command)?.[1];
          if (forwarded === undefined || !command.includes("'--full'")) throw new Error('missing remote review arguments');
          process.env.ELANOUS_REVIEW_PLACED = '1'; process.env.ELANOUS_REVIEW_OVERCAP_ALLOW = forwarded;
          try { remoteResult = await invoke(7005, merged, true); return { rc: remoteResult.result.failed }; }
          finally { delete process.env.ELANOUS_REVIEW_PLACED; delete process.env.ELANOUS_REVIEW_OVERCAP_ALLOW; }
        },
        localFiles: () => null, takeFiles: () => {}, overCapAllow: () => allowance ? [7005] : [],
        seedOutbox: () => null, mergeOutbox: async () => ({ appended: {}, jud: [] }), callId: () => 'proof',
        hosts: () => ({ localCap: 0, hosts: [{ host: 'remote', cap: 1, load1: 0, ncpu: 1 }] }),
        place: input => input.candidates.map(candidate => candidate.host),
        sleep: async () => false, now: () => 1, log: () => {},
      };
      const dispatch = () => placeSelfReview({ localHost: 'local', reviewArgv: ['7005', '--full', '--json'], prArgs: ['7005'], env: { NODE_ENV: 'test' }, policy: loadReviewPlacementPolicy() }, placement);
      const deniedRc = await dispatch(); const remoteDenied = remoteResult;
      allowance = true; const allowedRc = await dispatch(); const remoteAllowed = remoteResult;
      if (deniedRc !== 1 || remoteDenied?.result.results[0]?.refusal !== 'waiver-needed' || remoteDenied.calls !== 0 || allowedRc !== 0 || remoteAllowed?.result.failed !== 0 || remoteAllowed.calls !== 1) return { ok: false, reason: 'remote dispatch guard failed', diff: JSON.stringify({deniedRc,remoteDenied,allowedRc,remoteAllowed}) };
      seed(7006, 'pr-own'); writeFileSync(process.env.ELANOUS_TRAFFIC_SIGNAL, JSON.stringify({ reviewOverCapAllow: [7006] }));
      let interrupted = false; try { await invoke(7006, merged, true, false, true); } catch { interrupted = true; }
      const afterCut = await invoke(7006, merged, true);
      const duplicate = await invoke(7006, merged, true);
      if (!interrupted || afterCut.result.failed !== 0 || afterCut.calls !== 1 || duplicate.calls !== 0) return { ok: false, reason: 'interrupted guard retry failed', diff: JSON.stringify({interrupted,afterCut,duplicate}) };
      seed(7007, 'pr-own'); writeFileSync(process.env.ELANOUS_TRAFFIC_SIGNAL, JSON.stringify({ reviewOverCapAllow: [7007] }));
      let started!: () => void, release!: () => void;
      const entered = new Promise<void>(resolve => { started = resolve; });
      const hold = new Promise<void>(resolve => { release = resolve; });
      const first = invoke(7007, merged, true, false, false, async () => { started(); await hold; });
      await entered;
      const second = invoke(7007, merged, true);
      await Bun.sleep(100);
      release();
      const [firstResult, secondResult] = await Promise.all([first, second]);
      if (firstResult.calls !== 1 || firstResult.result.failed !== 0 || secondResult.calls !== 0 || secondResult.result.failed !== 1) return { ok: false, reason: 'concurrent guard claim failed', diff: JSON.stringify({firstResult,secondResult}) };
      ctx.recorder.event('reshop', { denied: denied.result.results[0]?.refusal, allowed: allowed.calls, saved, undetermined: undetermined.calls, newChange: newChange.result.results[0]?.refusal });
      return { ok: true };
    } finally { if (oldState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = oldState; if (oldTraffic === undefined) delete process.env.ELANOUS_TRAFFIC_SIGNAL; else process.env.ELANOUS_TRAFFIC_SIGNAL = oldTraffic; if (oldPlaced === undefined) delete process.env.ELANOUS_REVIEW_PLACED; else process.env.ELANOUS_REVIEW_PLACED = oldPlaced; if (oldAllow === undefined) delete process.env.ELANOUS_REVIEW_OVERCAP_ALLOW; else process.env.ELANOUS_REVIEW_OVERCAP_ALLOW = oldAllow; }
  },
}];
