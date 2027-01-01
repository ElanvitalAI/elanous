import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { liveDeskStore, runPregateLightJob } from '../../../kit/gate-desk/live.js';
import { readPregateReceipt } from '../../../kit/receipt/index.js';
import { holdVerdict, readHolds, setHold } from '../../../land-graph/land-graph.js';
import { loadReviewHoldPolicy, reviewAdmission } from '../../../land-graph/review-hold.js';
import { snapshotPath } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { liveFlowPorts } from '../../../land-graph/goal-flow/live.js';
import { loadFlowPolicy, nextAct } from '../../../land-graph/goal-flow/index.js';
import { applyTriage, livePrTriagePolicy, triageRows, type TriagePr } from '../../../kit/pr-aging/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { world } from './canary-doors.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'GOAL-WALK-HEARS-THE-LANDING', title: 'A goal walk repairs what the landing door refuses and asks for the receipt it boards on', async run(ctx) {
  const pr = 55840, plain = 55842, held = 55844; // not-policy: synthetic PRs
  const w = await world(ctx.universeRoot, '100', { [pr]: 'src/ux-sim/sim-world/mail/synthetic.ts', [plain]: 'src/sim/plain.ts', [held]: 'src/sim/held.ts' });
  const { stateRoot, repo } = w.paths, version = '0.4.5', cell = 'PROOF-CODE-CELL', source = join(import.meta.dir, '../../..');
    const script = `import { setElanousConfigDir } from ${JSON.stringify(join(source, 'elanous-config-dir.ts'))}; import { addItem } from ${JSON.stringify(join(source, 'release-loop/checklist.ts'))}; setElanousConfigDir(${JSON.stringify(stateRoot)}); addItem(${JSON.stringify(version)}, { id: ${JSON.stringify(cell)}, title: 'Synthetic code cell', owner: 'TC' });`;
  const setup = Bun.spawnSync([process.execPath, '-e', script], { env: process.env });
  if (setup.exitCode !== 0) return simWorldFailure(setup.stderr.toString());
  const head = (n: number) => w.heads.get(n)!, snap = snapshotPath(stateRoot, { slug: /[:/]([^/:]+\/[^/]+?)(?:\.git)?$/.exec(repo)?.[1] ?? null, cwd: repo });
  const list = (said = '') => { mkdirSync(dirname(snap), { recursive: true }); writeFileSync(snap, JSON.stringify({ v: 1, fetchedAt: Date.now(), prs: [pr, plain, held].map(number => ({ number, headRefOid: head(number), headRefName: 'fleet/synthetic', title: cell, body: `칸: ${cell}${said}`, files: [] })) })); };
  list(); w.setNow('proof_only.on', 1);
  const stream = (t: string) => new Response(t).body!;
  let admit = true, cls = 'review-required';
  const walk = (n: number) => { const ports = liveFlowPorts(stateRoot, repo, { pr: n, wait: true }, `run-${n}`, { spawnElanous: (() => ({ stdout: stream(JSON.stringify({ head: head(n), admit, cls, via: 'sim', why: 'reviewed' })), stderr: stream(''), exited: Promise.resolve(0) })) as never });
    return async () => { const a = await ports.gate('review', { pr: n, head: head(n) }); return a.ok ? 'ok' : a.code; }; };
  const asked = (n: number) => liveDeskStore(stateRoot).list('pregate-light-').filter(j => j.params.pr === String(n) && j.params.head === head(n)).length;
  const refused = await walk(pr)(), none = asked(pr), act = nextAct(loadFlowPolicy(), 'proof-only', []).act;
  list('\nChanges: tests only — a regression scene'); const said = await walk(pr)();
  admit = false; const waits = await walk(plain)(), early = asked(plain); admit = true;
  const again = walk(plain), first = await again(); await again(); await walk(plain)(); const once = asked(plain);
  // HELD-PR-IS-CHECKED-TOO: a hold stops the landing, not the check that its reader needs
  admit = false; cls = 'held'; const heldWalk = walk(held), paused = await heldWalk(); await heldWalk(); const heldAsked = asked(held);
  const now = Date.now(), p = (n: number, more: Partial<TriagePr> = {}): TriagePr => ({ pr: n, head: String(n).repeat(8), title: 'x', labels: [], held: true, headAt: { at: now - 3_600_000 }, green: null, olderReceipt: false, redSteps: [], landRefusals: [], draft: false, base: 'main', cell: null, ...more } as unknown as TriagePr);
  const pol = livePrTriagePolicy()!, rows = triageRows([p(1), p(2, { green: pol.greenStatuses[0]! }), p(3, { redSteps: ['focused'] }), p(4, { labels: [pol.keepLabels[0]!] }), p(5, { headAt: { at: now - 30 * 86_400_000 } as TriagePr['headAt'] })], pol, now).map(x => x.cls).join();
  // Drive a separate, actually held PR through the real review decision, desk worker and receipt reader.
  // Only the remote host is replaced: the desk's generated script runs in this local checkout.
  const failures: string[] = [], want = (label: string, expected: unknown, observed: unknown) => {
    if (JSON.stringify(expected) !== JSON.stringify(observed)) failures.push(`${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
  };
  const checkPr = 55990, testPath = 'docs/held.md';
  const v = await world(ctx.universeRoot, '100', { [checkPr]: testPath });
  v.push(checkPr, 'A held documentation change.\n');
  const checkHead = v.heads.get(checkPr)!, root = v.paths.stateRoot, checkout = v.paths.repo;
  setHold(root, checkPr, 'waiting for a reader', 'DIRECTOR');
  const decision = () => reviewAdmission({ pr: checkPr, head: checkHead, title: 'synthetic', labels: [], files: [testPath],
    landHold: holdVerdict(readHolds(root)[String(checkPr)]).block, pregateSecurity: { status: 'PASS', candidates: 0 },
    postLand: true, now: Date.now(), reviews: [], waivers: [], carries: () => ({ same: false, unmeasured: false, reason: 'new head' }) }, loadReviewHoldPolicy());
  const liveWalk = () => {
    const ports = liveFlowPorts(root, checkout, { pr: checkPr, wait: true }, 'real-held-walk', { spawnElanous: (() => {
      const answer = decision();
      return { stdout: stream(JSON.stringify({ ...answer, head: checkHead, via: 'sim-review' })), stderr: stream(''), exited: Promise.resolve(0) };
    }) as never });
    return async () => { const a = await ports.gate('review', { pr: checkPr, head: checkHead }); return a.ok ? 'ok' : a.code; };
  };
  let launched = 0, changed = 0;
  const fx = { ready: () => { changed++; return { ok: true }; }, close: () => { changed++; return { ok: true }; },
    launchPregate: () => { launched++; return { ok: true }; }, alive: () => false, incidents: () => null };
  const before = p(checkPr, { head: checkHead, held: !!holdVerdict(readHolds(root)[String(checkPr)]).block });
  const beforeRows = triageRows([before], pol, Date.now());
  want('unchecked held head asks for pregate', 'pregate', beforeRows[0]?.cls);
  applyTriage(beforeRows, pol, fx, {}, new Date());
  want('triage launches the first check without changing the PR', [1, 0], [launched, changed]);
  launched = 0;
  const twice = liveWalk();
  want('first hold', 'paused', await twice());
  want('second hold', 'paused', await twice());
  const jobs = () => liveDeskStore(root).list('pregate-light-').filter(j => j.params.pr === String(checkPr) && j.params.head === checkHead);
  want('one check requested for held head', 1, jobs().length);
  const job = jobs()[0];
  if (job) {
    execFileSync('git', ['checkout', '-q', '--detach', checkHead], { cwd: checkout });
    const outcome = runPregateLightJob({ ...job, status: 'running', host: 'sim-local' }, {
      stateRoot: root, seatState: root, timeoutMs: 60_000, ratchet: null, ensureCommit: () => ({ ok: true }),
      runRemote: (_head, script) => { const r = spawnSync(process.execPath, ['-e', script], { cwd: checkout, encoding: 'utf8', timeout: 60_000 });
        return { kind: 'done', rc: r.status ?? 1, stdout: r.stdout ?? '', stderr: r.stderr ?? '' }; },
    });
    const path = 'receiptPath' in outcome ? outcome.receiptPath : undefined;
    const receipt = path ? readPregateReceipt(dirname(path), { expectedPr: checkPr }) : null;
    want('check produced a same-head receipt', checkHead, receipt?.head ?? null);
    want('diff check actually passed', true, receipt?.passedSteps?.includes('diff-check') ?? false);
    want('receipt is green', 'LIGHT_PASS_NOT_FULL_GATE', receipt?.status ?? null);
    const afterCheck = decision();
    want('hold survives check', 'held', afterCheck.admit ? 'admitted' : afterCheck.cls);
    want('walk still pauses after receipt', 'paused', await liveWalk()());
    want('no second desk job', 1, jobs().length);
    const facts = p(checkPr, { head: checkHead, held: !!holdVerdict(readHolds(root)[String(checkPr)]).block, green: receipt?.status ?? null });
    const after = triageRows([facts], pol, Date.now());
    want('triage after receipt keeps the hold', 'keep', after[0]?.cls);
    applyTriage(after, pol, fx, {}, new Date());
    want('no follow-up triage check or state change', [0, 0], [launched, changed]);
    const edges = [p(2, { green: pol.greenStatuses[0]! }), p(3, { redSteps: ['focused'] }), p(4, { labels: [pol.keepLabels[0]!] })];
    applyTriage(triageRows(edges, pol, now), pol, fx, {}, new Date());
    want('green red and keep-label holds launch no checks', [0, 0], [launched, changed]);
  }
  const got = { paused, heldAsked, rows, refused, none, act, said, waits, early, first, once, failures };
  ctx.recorder.event('land.goal-walk-hears', got);
  return failures.length === 0 && paused === 'paused' && heldAsked === 1 && rows === 'pregate,keep,keep,keep,pregate' && refused === 'proof-only' && none === 0 && act === 'repair' && said === 'ok' && waits === 'pending' && early === 0 && first === 'ok' && once === 1
    ? { ok: true } : { ok: false, reason: 'the walk did not hear the landing door', diff: JSON.stringify(got) };
} }];
