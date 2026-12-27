// Replay the December 9 false positive with a real Git origin and isolated mission outputs.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { triageFleetStep, triageRunOnce } from '../../../cli/land-graph-cli.js';
import { livePrTriagePolicy, prAgingPolicyPath, type TriagePr } from '../../../kit/pr-aging/index.js';
import { fleetFactsCommand, parseFleetFacts, parseFleetTriagePolicy } from '../../../kit/pr-aging/fleet-triage.js';
import { loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import type { PrInfo } from '../../../land-graph/land-graph.js';

function repository(root: string) {
  const cwd = join(root, 'clone');
  const origin = join(root, 'origin.git');
  mkdirSync(cwd);
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  git('init', '-q', '--bare', origin);
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'SimKit');
  git('config', 'user.email', 'sim@example.invalid');
  git('config', 'commit.gpgSign', 'false');
  git('remote', 'add', 'origin', origin);
  const put = (file: string, value: string) => writeFileSync(join(cwd, file), value + '\n');
  const commit = (title: string) => { git('add', '.'); git('commit', '-qm', title); };
  put('b', 'base'); commit('base');
  for (const [n, file, value] of [[1,'a','landed'],[2,'c','same'],[3,'c','same'],[4,'b','conflict'],[5,'d','recent']] as const) {
    git('checkout', '-qb', 'p' + n, 'main');
    put(file, value); commit('change ' + n);
  }
  git('checkout', '-q', 'main');
  put('a', 'landed'); put('b', 'main'); commit('combined');
  put('d', 'recent'); commit('recent');
  put('d', 'changed again'); commit('later');
  git('push', '-q', 'origin', 'main', ...[1,2,3,4,5].map(n => 'p' + n + ':refs/pull/' + n + '/head'));
  git('update-ref', 'refs/prtriage/6', 'p1'); // stale cache, no longer on origin
  const stdout = execFileSync('sh', ['-c', fleetFactsCommand(cwd, [1,2,3,4,5,6], 21)], { cwd, encoding: 'utf8' });
  return { stdout, head: (n: number) => git('rev-parse', 'p' + n) };
}

// U1 / E1: a full conductor cannot block reads, and a moved head cannot consume an old verdict.
export async function prLeadReadSeatProof(root: string): Promise<string | null> {
  const now = new Date();
  const conductor = join(root, 'loop-agents', 'fleet-conductor');
  const home = join(root, 'land-graph');
  const queue = join(home, 'queue');
  mkdirSync(conductor, { recursive: true });
  mkdirSync(home, { recursive: true });
  writeFileSync(join(conductor, 'candidates.json'), JSON.stringify({ at: now.toISOString(), capacity: { room: 0, queued: 0 } }));
  writeFileSync(queue, '');
  const fleet = parseFleetTriagePolicy(readFileSync(prAgingPolicyPath(), 'utf8'));
  const prs: PrInfo[] = [1, 2, 3].map(n => ({ number: n, head: String(n).repeat(40), base: 'main', state: 'OPEN',
    draft: false, headRef: fleet.agentBranchPrefixes[0] + n, author: fleet.agentAuthors[0]!, title: 'Change ' + n, files: ['src/change.ts'] }));
  writeFileSync(join(home, 'train.jsonl'), prs.map(p => JSON.stringify({ event: 'train.parked', pr: p.number, head: p.head, why: 'conflict' })).join('\n'));
  const originalHeads = prs.map(p => p.head);
  const cells = new Set<string>();
  const prompts: string[] = [];
  let finished = false;
  const source = { seatRoot: root, cellOf: () => null, reviewFail: () => false, reviewMust: () => null };
  const run = () => triageRunOnce({ stateRoot: root, listPrs: async () => prs,
    headTimes: () => new Map(prs.map(p => [p.head, +now - 100 * 3600_000])) }, livePrTriagePolicy()!, now,
    { enabled: true, force: true, started: Date.now() },
    () => ({ close: () => { throw Error('unexpected close'); }, ready: () => ({ ok: false }), alive: () => false, incidents: () => null }),
    { board: [], queue, facts: new Map(), decide: () => 'keep',
      leadBoard: { has: id => cells.has(id), add: c => { cells.add(c.id); } }, jobPorts: { door: () => ({ ok: false }) },
      judge: { dispatch: prompt => { prompts.push(prompt); return { ok: true, missionId: 'read-mission' }; },
        readOut: () => finished ? JSON.stringify(originalHeads.map((head, i) => ({ pr: i + 1, head, action: 're-implement', reason: 'checked exact head' }))) : null } }, source);
  const first = await run();
  const book = JSON.parse(readFileSync(join(home, 'pr-triage-fleet.json'), 'utf8')).book;
  if (prompts.length !== 1 || !prompts[0]!.includes('PR-LEAD read-only triage') ||
      JSON.parse(prompts[0]!.split('\n').at(-1)!).length !== 3 || Object.values(book.jobs).length !== 1 ||
      !first.r.ledger.every(r => r.lead?.goal && !r.lead?.wait) || readFileSync(join(home, 'pr-triage.json'), 'utf8').includes('"unanswered"'))
    return 'Room zero did not dispatch and record one read mission for the parked heads';
  prs[2] = { ...prs[2]!, head: 'f'.repeat(40) };
  finished = true;
  const second = await run();
  if (second.r.ledger.filter(r => r.state === 'recarded').map(r => r.pr).join() !== '1,2' ||
      second.r.ledger.find(r => r.pr === 3)?.lead?.verdict || cells.size !== 2 ||
      prompts.filter(p => p.includes('PR-LEAD read-only triage')).length !== 1)
    return 'Read verdict was lost or applied to a moved head';
  return null;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PR-TRIAGE-FLEET-ORGAN', title: 'Remote facts and bounded read-only PR judges',
  async run(ctx) {
    const root = ctx.universeRoot;
    const readFailure = await prLeadReadSeatProof(join(root, 'lead-read'));
    if (readFailure) return simWorldFailure(readFailure);
    const home = join(root, 'land-graph');
    mkdirSync(home, { recursive: true });
    const queue = join(home, 'queue');
    writeFileSync(queue, '9|queued\n');
    const now = Date.parse('2026-12-17T00:00:00Z');
    writeFileSync(join(home, 'ledger.jsonl'), JSON.stringify({ pr: 10, event: 'landing', at: '2026-12-17T00:00:00Z' }) + '\n');
    const repo = repository(root);
    const facts = parseFleetFacts(repo.stdout);
    if (facts.size !== 5 || facts.has(6) || !facts.get(1)?.inMain || facts.get(1)?.patchIdInMain ||
        !facts.get(4)?.conflict || !facts.get(5)?.patchIdInMain || facts.get(5)?.inMain)
      return simWorldFailure('Expected tree-only #1, conflict #4, patch-only #5 and missing #6');
    const ids = Array.from({ length: 80 }, (_, i) => i + 1);
    const heads = ids.map(n => n <= 5 ? repo.head(n) : n === 6 ? repo.head(1) : n.toString(16).padStart(40, '0'));
    const extra = [7,8,9,10,11,12,13,14,15,16].map(n =>
      ['F', n, n === 7 ? 'a'.repeat(40) : heads[n-1], 'b'.repeat(40), n === 8 ? 0 : 1, '-', 0, n === 8 ? 0 : 1, 0].join('\t'));
    const closed: number[] = [], prompts: string[] = [];
    const comments: string[] = [];
    const policy = livePrTriagePolicy()!;
    const run = async (hours: number, numbers: number[], status: 'ok' | 'host-refused' | 'failed') => {
      const inputs: TriagePr[] = numbers.map(pr => ({
        pr, head: hours && pr === 18 ? 'e'.repeat(40) : heads[pr-1]!, headRef: pr === 15 ? 'personal/work' : 'fleet/p' + pr,
        base: pr === 12 ? 'fleet/p11' : 'main', title: 'Change ' + pr, draft: false, held: pr === 14,
        labels: pr === 13 || (hours && pr === 19) ? ['elanous:keep'] : [],
        files: [pr === 2 || pr === 3 ? 'c' : 'file' + pr], green: null, olderReceipt: false, redSteps: [], landRefusals: [],
        headAt: { at: now - 90 * 3600000, source: 'commit' }, cell: pr === 3 || pr === 4 ? { id: 'DEC-09', status: 'working' } : pr === 2 || pr === 17 ? { id: 'DEC-10', status: 'green' } : null, // a duplicate closes only when its cell is green (#51745)
      }));
      const prs = inputs.map(({ createdAt: _ms, ...p }) => ({ ...p, number: p.pr, state: 'OPEN' as const, files: [...p.files!], labels: [...p.labels], author: 'OP', authorLogin: p.pr === 16 ? 'human' : 'joosung80' }));
      await triageFleetStep({ stateRoot: root }, prs, inputs, policy, new Date(now + hours * 3600000),
        { enabled: true, force: true, started: Date.now() }, {
          close(n, comment) { closed.push(n); comments.push(comment); return { ok: true }; },
          ready: () => ({ ok: false }), alive: () => false, incidents: () => null, notifySuperseded: () => ({ ok: true }),
        }, { queue, board: [], decide: () => ({ choice: 'keep', rationale: 'distinct', confidence: 1 }),
          route: command => {
            if (!command.includes('--since=21.days')) throw new Error('Wrong main history window');
            return { status, host: 'fixture', exitCode: status === 'ok' ? 0 : 4, stdout: repo.stdout + extra.join('\n') };
          },
          judge: {
            dispatch(prompt) { prompts.push(prompt); return { ok: true, missionId: 'judge-' + prompts.length }; },
            readOut(job) {
              if (job.missionId !== 'judge-1') return null;
              return '[{"pr":17,"verdict":"close"},{"pr":18,"verdict":"close"},{"pr":19,"verdict":"close"},{"pr":20,"verdict":"keep"},{"pr":21,"verdict":"rework"}]';
            },
          },
        });
      return JSON.parse(readFileSync(join(home, 'pr-triage-fleet.json'), 'utf8'));
    };
    const first = await run(0, ids, 'ok');
    ctx.recorder.event('triage.first', { closed: [...closed], batches: prompts.length, facts: first.facts });
    if (closed.join() !== '1,2,5' || first.rows.some((r: {pr:number; cls:string}) => [3,4].includes(r.pr) && r.cls === 'dup-patch'))
      return simWorldFailure('Unexpected fact closes: ' + closed);
    if (prompts.length !== 3 || prompts.some(p => !p.includes('read-only') || !p.includes('Do NOT push') || p.split('\n').filter(l => l.startsWith('{"pr":')).length !== 20) ||
        !first.acts.some((a: {why:string}) => a.why.includes('(agy)'))) return simWorldFailure('Expected three read-only agy batches of 20');
    const second = await run(1, [1,17,18,19,20,21], 'host-refused');
    if (closed.join() !== '1,2,5' || second.at !== first.at) return simWorldFailure('Judge acted during failed facts read');
    await run(1, [17,18,19,20,21], 'ok');
    if (closed.join() !== '1,2,5,17' || second.facts.n !== 0 || comments.some((c,i) => !c.includes('gh pr reopen ' + [1,2,5,17][i])))
      return simWorldFailure('Unsafe close, missing reopening command, or lost verdict: ' + closed);
    await run(72, [20,21], 'ok');
    if (closed.length !== 4 || prompts.some((p,i) => i >= 3 && /"pr":2[01],/.test(p))) return simWorldFailure('Early rejudgment or failed fetch accepted');
    await run(73, [20,21], 'ok');
    const last = prompts.at(-1)!;
    if (!last.includes('"pr":20,') || !last.includes('"pr":21,')) return simWorldFailure('Missing rejudgment at 72 hours');
    ctx.recorder.event('simkit.metric', { closed: closed.length, batches: prompts.length });
    return { ok: true };
  },
}, {
  id: 'GOAL-PR-TRIAGE-FLEET-REPO-PATH-PROOF', title: 'Retry routed Git facts until a readiness checkout recovers',
  async run(ctx) {
    const root = ctx.universeRoot;
    const remote = join(root, 'remote');
    const home = join(root, 'land-graph');
    mkdirSync(remote, { recursive: true });
    mkdirSync(home, { recursive: true });
    const repo = repository(root);
    const paths = loadReadinessPolicy().repoPaths;
    const pol = parseFleetTriagePolicy(readFileSync(prAgingPolicyPath(), 'utf8'));
    const retry = pol.retryMinutes * 60_000;
    const now = Date.parse('2026-12-20T00:00:00Z');
    const head = repo.head(1);
    const pr = { number: 1, head, state: 'OPEN' as const, base: 'main', draft: false, title: 'Change one',
      headRef: pol.agentBranchPrefixes[0] + 'change', author: pol.agentAuthors[0]!, files: ['a'], labels: [] };
    const state = join(home, 'pr-triage-fleet.json');
    const observations = () => readFileSync(join(home, 'pr-triage.jsonl'), 'utf8').trim().split('\n')
      .map(line => JSON.parse(line)).filter(row => row.state === 'facts-failed');
    const closed: number[] = [];
    const calls: string[] = [];
    const attempts = () => calls.length;
    let reads = 0;
    const run = async (offset: number, failure?: string, skip?: 'disabled' | 'expired') => {
      const stateRoot = skip ? join(root, skip) : root;
      const { r } = await triageRunOnce({ stateRoot, listPrs: async () => [pr],
        headTimes: () => new Map([[head, now - 90 * 3600000]]) }, livePrTriagePolicy()!, new Date(now + offset),
        { enabled: skip !== 'disabled', force: false, started: skip === 'expired' ? 0 : Date.now() },
        () => ({ close(n) { closed.push(n); return { ok: true }; }, ready: () => ({ ok: false }),
          alive: () => false, incidents: () => null, notifySuperseded: () => ({ ok: true }) }),
        { board: [], queue: join(home, 'queue'), decide: () => ({ choice: 'keep', rationale: 'fixture', confidence: 1 }),
          judge: { dispatch: () => ({ ok: false }), readOut() { reads++; return '[{"pr":1,"verdict":"close"}]'; } },
          route(command) {
            calls.push(command);
            if (failure) return { status: failure, host: '', exitCode: null, stdout: repo.stdout };
            const result = spawnSync('sh', ['-c', command], { cwd: remote, env: { ...process.env, HOME: remote }, encoding: 'utf8' });
            return { status: result.status === 0 ? 'ok' : 'command-failed', host: '', exitCode: result.status, stdout: result.stdout };
          } }, { seatRoot: root, cellOf: () => null, reviewMust: () => null, reviewFail: () => false });
      return { snapshot: JSON.parse(readFileSync(join(stateRoot, 'land-graph', 'pr-triage-fleet.json'), 'utf8')),
        rows: r.ledger, close: r.protectedClose };
    };
    const atFailure = new Date(now - retry).toISOString();
    const job = { at: atFailure, missionId: 'pending', out: '', prs: [{ pr: 1, head }] };
    const failures: string[] = [];
    for (const skip of ['disabled', 'expired'] as const) {
      const dir = join(root, skip, 'land-graph');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'pr-triage-fleet.json'), JSON.stringify({ at: atFailure, facts: { status: 'command-failed' },
        book: { jobs: { pending: job }, judged: {} } }));
      const { snapshot, close } = await run(0, undefined, skip);
      const result = close(1, 'steward');
      if (snapshot.at || snapshot.failedAt !== atFailure || !snapshot.book.jobs.pending || reads || attempts() ||
          result.ok || result.why !== 'Fleet facts unavailable' || closed.length) failures.push(skip);
    }
    if (failures.length) return simWorldFailure('Legacy failure did not hold pending verdict and close: ' + failures);
    // checkoutScript in host-readiness must reject an empty directory, not treat it as a checkout.
    mkdirSync(join(remote, paths[0]!), { recursive: true });
    // Old installations have a recent failure incorrectly marked as a completed scan.
    writeFileSync(state, JSON.stringify({ at: new Date(now - retry).toISOString(), facts: { status: 'command-failed' } }));
    const first = await run(0);
    if (first.snapshot.at || observations()[0]?.status !== 'command-failed' || closed.length)
      return simWorldFailure('Missing checkout advanced success time, closed a PR or lost the failure row');
    const positions = paths.map(path => calls[0]?.indexOf('$HOME/' + path) ?? -1);
    if (positions.some((pos, i) => pos < 0 || (i > 0 && pos <= positions[i - 1]!)))
      return simWorldFailure('Facts command omitted or reordered readiness paths');
    await run(retry - 1);
    if (attempts() !== 1) return simWorldFailure('Retried before the policy delay');
    await run(retry, 'timeout');
    await run(2 * retry, 'host-refused');
    if (attempts() !== 3 || observations().length !== 1 || closed.length)
      return simWorldFailure('Failure streak lost a retry, repeated its observation or accepted failed stdout');
    const checkout = join(remote, paths[1] ?? paths[0]!);
    mkdirSync(dirname(checkout), { recursive: true });
    symlinkSync(join(root, 'clone'), checkout, 'dir');
    const recovered = await run(3 * retry);
    const at = new Date(now + 3 * retry).toISOString();
    if (recovered.snapshot.at !== at || recovered.snapshot.failedAt || closed.join() !== '1' ||
        !recovered.rows.some(row => row.cls === 'absorbed-close' && row.state === 'closed'))
      return simWorldFailure('Readiness fallback did not produce the in-main close row');
    await run(4 * retry);
    if (attempts() !== 4) return simWorldFailure('Success did not restore the normal schedule');
    const next = await run(3 * retry + pol.everyHours * 3600000, 'timeout');
    if (next.snapshot.at !== at || observations().length !== 2) return simWorldFailure('New streak lost the last success or observation');
    // Independent run: no pending judge verdict can account for these automatic closes.
    const massRoot = join(root, 'mass');
    const massHome = join(massRoot, 'land-graph');
    mkdirSync(massHome, { recursive: true });
    const massPrs = Array.from({ length: 281 }, (_, i) => ({
      ...pr, number: i + 1, head: i < 3 ? repo.head(i + 1) : (i + 1).toString(16).padStart(40, '0'),
      title: `Change ${i + 1}`, headRef: pol.agentBranchPrefixes[0] + (i + 1),
      files: [i === 0 ? 'a' : i < 3 ? 'c' : `file${i + 1}`],
    }));
    const massClosed: number[] = [];
    let massStatus = '', massCalls = 0;
    const mass = await triageRunOnce({ stateRoot: massRoot, listPrs: async () => massPrs,
      headTimes: () => new Map(massPrs.map(p => [p.head, now - 90 * 3600000])) }, livePrTriagePolicy()!, new Date(now),
      { enabled: true, force: false, started: Date.now() },
      () => ({ close(n) { massClosed.push(n); return { ok: true }; }, ready: () => ({ ok: false }),
        alive: () => false, incidents: () => null, notifySuperseded: () => ({ ok: true }) }),
      { board: [], queue: join(massHome, 'queue'), decide: () => ({ choice: 'keep', rationale: 'fixture', confidence: 1 }),
        judge: { dispatch: () => ({ ok: false }), readOut: () => null },
        route(command) {
          massCalls++;
          const result = spawnSync('sh', ['-c', command], { cwd: remote, env: { ...process.env, HOME: remote }, encoding: 'utf8' });
          massStatus = result.status === 0 ? 'ok' : 'command-failed';
          return { status: massStatus, host: 'fixture', exitCode: result.status, stdout: result.stdout };
        } }, { seatRoot: massRoot, cellOf: (p) => p.number === 2 || p.number === 3 ? { id: 'DUP', status: 'green' } : null,
        reviewMust: () => null, reviewFail: () => false });
    const massSnapshot = JSON.parse(readFileSync(join(massHome, 'pr-triage-fleet.json'), 'utf8'));
    if (mass.r.ledger.length !== 281 || massCalls !== 1 || massStatus !== 'ok' || massSnapshot.at !== new Date(now).toISOString())
      return simWorldFailure(`Expected 281 classified, one successful routed run and completed at ${new Date(now).toISOString()}; observed ${JSON.stringify({ count: mass.r.ledger.length, massCalls, massStatus, at: massSnapshot.at })}`);
    const massRows = mass.r.ledger.filter(row => row.state === 'closed').map(row => [row.pr, row.cls]);
    const massLog = readFileSync(join(massHome, 'pr-triage.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    if (massClosed.join() !== '1,2' || !massRows.some(([n, cls]) => n === 1 && cls === 'absorbed-close') ||
        !massRows.some(([n, cls]) => n === 2 && cls === 'dup-close') ||
        !massLog.some(row => row.pr === 1 && row.cls === 'absorbed-close' && row.state === 'closed') ||
        !massLog.some(row => row.pr === 2 && row.cls === 'dup-close' && row.state === 'closed'))
      return simWorldFailure(`Expected automatic in-main PR 1 and duplicate PR 2 closes with observation rows; observed ${JSON.stringify({ massClosed, massRows, logged: massLog.filter(row => row.pr <= 2) })}`);
    const failRoot = join(root, 'close-failure');
    const failHome = join(failRoot, 'land-graph');
    mkdirSync(failHome, { recursive: true });
    let closeAttempts = 0, failRoutes = 0;
    const priorSuccess = new Date(now - (pol.everyHours + 1) * 3600000).toISOString();
    writeFileSync(join(failHome, 'pr-triage-fleet.json'), JSON.stringify({ at: priorSuccess, facts: { status: 'ok' } }));
    const closeRun = async (offset: number) => triageRunOnce({ stateRoot: failRoot, listPrs: async () => [pr],
      headTimes: () => new Map([[head, now - 90 * 3600000]]) }, livePrTriagePolicy()!, new Date(now + offset),
      { enabled: true, force: false, started: Date.now() },
      () => ({ close: () => { closeAttempts++; return { ok: false, why: 'command-failed' }; }, ready: () => ({ ok: false }),
        alive: () => false, incidents: () => null, notifySuperseded: () => ({ ok: true }) }),
      { board: [], queue: join(failHome, 'queue'), decide: () => ({ choice: 'keep', rationale: 'fixture', confidence: 1 }),
        judge: { dispatch: () => ({ ok: false }), readOut: () => null },
        route(command) {
          failRoutes++;
          const result = spawnSync('sh', ['-c', command], { cwd: remote, env: { ...process.env, HOME: remote }, encoding: 'utf8' });
          return { status: result.status === 0 ? 'ok' : 'command-failed', host: 'fixture', exitCode: result.status, stdout: result.stdout };
        } }, { seatRoot: failRoot, cellOf: () => null, reviewMust: () => null, reviewFail: () => false });
    // A second pending judge must be read on the next run even when PR 1's close fails.
    const secondHead = repo.head(2);
    const secondPr = { ...pr, number: 2, head: secondHead, files: ['c'], headRef: pol.agentBranchPrefixes[0] + 'second' };
    const pendingRoot = join(root, 'pending-isolation');
    const pendingHome = join(pendingRoot, 'land-graph');
    mkdirSync(pendingHome, { recursive: true });
    writeFileSync(join(pendingHome, 'pr-triage-fleet.json'), JSON.stringify({ at: priorSuccess, facts: { status: 'ok' }, book: {
      jobs: { second: { at: new Date(now).toISOString(), missionId: 'second', out: '', prs: [{ pr: 2, head: secondHead }] } }, judged: {} } }));
    let pendingReads = 0;
    const pendingRun = async (offset: number) => triageRunOnce({ stateRoot: pendingRoot, listPrs: async () => [pr, secondPr],
      headTimes: () => new Map([[head, now - 90 * 3600000], [secondHead, now - 90 * 3600000]]) }, livePrTriagePolicy()!, new Date(now + offset),
      { enabled: true, force: false, started: Date.now() },
      () => ({ close: () => ({ ok: false, why: 'command-failed' }), ready: () => ({ ok: false }),
        alive: () => false, incidents: () => null, notifySuperseded: () => ({ ok: true }) }),
      { board: [], queue: join(pendingHome, 'queue'), decide: () => ({ choice: 'keep', rationale: 'fixture', confidence: 1 }),
        judge: { dispatch: () => ({ ok: false }), readOut: () => { pendingReads++; return pendingReads === 1 ? null : '[{"pr":2,"verdict":"keep"}]'; } },
        route(command) {
          const result = spawnSync('sh', ['-c', command], { cwd: remote, env: { ...process.env, HOME: remote }, encoding: 'utf8' });
          return { status: result.status === 0 ? 'ok' : 'command-failed', host: 'fixture', exitCode: result.status, stdout: result.stdout };
        } }, { seatRoot: pendingRoot, cellOf: () => null, reviewMust: () => null, reviewFail: () => false });
    await pendingRun(0);
    await pendingRun(1);
    if (pendingReads !== 2) return simWorldFailure(`Other PR's pending judge was blocked after failed close: ${pendingReads} reads`);
    const pendingSnapshot = JSON.parse(readFileSync(join(pendingHome, 'pr-triage-fleet.json'), 'utf8'));
    if (pendingSnapshot.book.judged[`2@${secondHead}`]?.verdict !== 'keep' || pendingSnapshot.failedAt)
      return simWorldFailure(`Other PR's verdict was not processed independently: ${JSON.stringify(pendingSnapshot)}`);
    await closeRun(0);
    const closeRows = readFileSync(join(failHome, 'pr-triage.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    if (closeAttempts !== 1 || !closeRows.some(row => row.pr === 1 && row.cls === 'absorbed-close' && row.state === 'failed' && row.why.includes('command-failed')))
      return simWorldFailure(`Expected one failed close and its command-failed observation for PR 1; observed ${JSON.stringify({ closeAttempts, closeRows })}`);
    // A close failure is per PR; successful fleet facts still advance the fleet timestamp.
    const failedCloseSnapshot = JSON.parse(readFileSync(join(failHome, 'pr-triage-fleet.json'), 'utf8'));
    if (failedCloseSnapshot.at !== new Date(now).toISOString() || failedCloseSnapshot.failedAt || !failedCloseSnapshot.closeFailures?.[`1@${head}`])
      return simWorldFailure(`Failed close lost isolated retry state or successful facts timestamp: ${JSON.stringify(failedCloseSnapshot)}`);
    await closeRun(retry - 1);
    if (failRoutes !== 1 || closeAttempts !== 1) return simWorldFailure('Failed close retried before the policy delay');
    await closeRun(retry);
    if (Number(failRoutes) !== 2 || Number(closeAttempts) !== 2) return simWorldFailure('Failed close was not retried after the policy delay');
    ctx.recorder.event('simkit.metric', { attempts: calls.length, streaks: observations().length, closed });
    return { ok: true };
  },
}];
