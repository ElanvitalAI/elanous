import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolveLandPrNow } from '../../../cli/land-graph-cli.js';
import { ghGovernorPolicyPath, parseGhGovernorPolicy } from '../../../kit/gh-governor/index.js';
import { refreshLocalGitLatest, type LocalGitRunner } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { runLandTrain } from '../../../land-graph/train/body.js';
import { loadLandTrainPolicyFile, readSharedPrHeads } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import type { SimWorldScenario } from '../types.js';

const numbers = [101, 102, 103, 104, 105, 106, 107];
const sha = (n: number) => n.toString(16).padStart(40, '0');
const prs = numbers.map(number => ({
  number, headRefOid: sha(number), headRefName: `feature/${number}`, baseRefName: 'main',
  state: 'OPEN', isDraft: false, files: [{ path: `src/${number}.ts` }],
}));

function device(root: string, policy: ReturnType<typeof parseGhGovernorPolicy>) {
  let time = 0;
  let timeouts = 0;
  let refused = false;
  const now = () => time;
  const git: LocalGitRunner = (_, args) => {
    const ref = args.at(-1)!;
    if (args[0] === 'fetch') {
      if (timeouts-- > 0) return { status: null, stdout: '', stderr: 'spawnSync git ETIMEDOUT' };
      if (refused) return { status: 128, stdout: '', stderr: 'fatal: connection refused' };
      return { status: 0, stdout: '', stderr: '' };
    }
    if (args[0] === 'for-each-ref') return { status: 0, stdout: numbers.map(n => `${sha(n)} ${ref}${n}`).join('\n'), stderr: '' };
    if (args[0] === 'rev-parse') return { status: 0, stdout: sha(ref.endsWith('/main') ? 1 : Number(ref.split('/').pop())), stderr: '' };
    if (['merge-base', 'show', 'log', 'cat-file'].includes(args[0]!)) return { status: 1, stdout: '', stderr: '' };
    if (args[0] === 'diff') return { status: 0, stdout: 'src/example.ts', stderr: '' };
    throw new Error(`Unexpected git command ${args[0]}`);
  };
  const paths = { stateRoot: root, repo: root, tools: root, seatState: root, ledgerFile: '', landLock: '', predictorFile: '', knowhowFile: '' };
  return {
    refresh(at: number, slow = 0, rejectRetry = false) {
      time = at;
      timeouts = slow;
      refused = rejectRetry;
      return refreshLocalGitLatest({ slug: null, cwd: root }, { stateRoot: root, repo: root, git, now, policy, prNumbers: numbers, allOpen: true });
    },
    heads: (at: number) => readSharedPrHeads(paths, numbers, at, policy),
    read: (n: number, at: number) => resolveLandPrNow(n, {
      repo: { root, slug: null }, stateRoot: root, now: () => at, policy, git, snapshot: { fetchedAt: at, prs },
    }),
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-LOCAL-GIT-REFRESH-TIMEOUT',
  title: 'Retained PR heads and verify retries protect green trains during slow refreshes',
  async run(ctx) {
    const gov = parseGhGovernorPolicy(readFileSync(ghGovernorPolicyPath(), 'utf8'));
    const policy = parseLandTrainPolicy(loadLandTrainPolicyFile());
    const start = Date.parse('2026-12-13T00:00:00Z');
    // Contract fixture, independent of the longer shipped freshness limit.
    const edge = device(join(ctx.universeRoot, 'edge'), {
      ...gov, localGitLatest: { ...gov.localGitLatest, staleMaxSec: 600, retainedGraceSec: 600 },
    });
    edge.refresh(start);
    for (let s = 120; s <= 1080; s += 120) {
      const at = start + s * 1000;
      const r = edge.refresh(at, 2);
      if (!r.ok || !r.state.lastFailure?.retainedHeads || edge.read(101, at)?.head !== '0000000000000000000000000000000000000065')
        return { ok: false, diff: `Lost retained head at ${s}s` };
    }
    if (!edge.read(101, start + 1199999) || edge.read(101, start + 1200000) !== null)
      return { ok: false, diff: 'Expected expiry exactly at 1200s' };
    edge.refresh(start + 1320000);
    if (edge.refresh(start + 1440000, 1, true).ok || edge.read(101, start + 1440000) !== null)
      return { ok: false, diff: 'A refused retry received grace' };

    // Six virtual hours. Every tenth batch times out, every third such retry also times out.
    const live = device(ctx.universeRoot, gov);
    let failures = 0;
    let successes = 0;
    let unreadable = 0;
    let missing = 0;
    const cars: Car[] = [];
    for (let tick = 1; tick <= 180; tick++) {
      const at = start + tick * 120000;
      const { state } = live.refresh(at, (tick + 2) % 30 === 0 ? 2 : (tick + 2) % 10 === 0 ? 1 : 0);
      failures = state.failures;
      successes = state.refreshes;
      if (tick <= 150) continue;
      const heads = live.heads(at);
      for (const n of numbers) {
        const pr = live.read(n, at);
        const head = heads.get(n);
        if (!pr) unreadable++;
        else if (!head || head !== pr.head) missing++;
        else if (tick === 178) cars.push({ pr: n, head, files: [`src/${n}.ts`], changedLines: 40, priorRefusals: 0, receipt: `GREEN/${n}` });
      }
    }
    let clock = start + 178 * 120000;
    let checkedAt: number | undefined;
    let checks = 0;
    let main = 1;
    const waits: number[] = [];
    const result = await runLandTrain(cars, {
      async main() { return sha(main); },
      async build(_, batch) { return { commit: sha(500), merged: [...batch], conflicts: [] }; },
      async check() { checks++; checkedAt = clock; return { verdict: 'green', detail: 'sim green', signature: '' }; },
      async verifyReceipt(car) {
        if (checkedAt !== undefined && clock - checkedAt < 125000)
          return { why: 'Pull request commit could not be verified', reboard: { to: null }, transient: true };
        return { head: car.head, receipt: car.receipt, reviewRequired: false };
      },
      async land() { return { landed: true, detail: 'sim land', mergeSha: sha(++main) }; },
      async wait(ms) { waits.push(ms); clock += ms; },
      now: () => clock, ledger: event => ctx.recorder.event('train', event),
    }, policy, { root: ctx.universeRoot });
    const unverified = result.sentBack.filter(row => /could not be verified/i.test(row.why)).length;
    const failurePct = 100 * failures / (successes + failures);
    const rejected = unreadable + missing + unverified;
    const greenReturned = checks > 0 && result.sentBack.length > 0 ? 1 : 0;
    const metrics = { failures, successes, unreadable, missing, unverified, rejected, greenReturned, checks, landed: result.landed.length };
    // SimKit sums metrics across seeds and engines. Keep the percentage per run.
    ctx.recorder.event('refresh-window', { failurePct, hours: 6 });
    ctx.recorder.event('simkit.metric', metrics);
    const ok = successes + failures === 180 && failures === 6 && failurePct < 5 && rejected < 5 && greenReturned === 0
      && checks === 1 && result.landed.length === 7 && waits.join() === '45000,45000,45000'
      && !!policy.verify && policy.verify.readRetries * policy.verify.readRetrySec > gov.localGitLatest.refreshIntervalSec;
    return ok ? { ok: true } : { ok: false, diff: JSON.stringify({ metrics, waits }) };
  },
}];
