// TRAIN-QUEUE-RESOLUTION-CLAIM-BUSY (0.4.19 P0) — the land audit's #1 refusal on 12-18 was «queue resolution did not return a result or
// claim was busy»: the train's take waited on tick.lock, which the single-PR land tick holds for its whole run, so every pick during a
// tick dropped its whole composed train · and a re-gate in flight was a silent gap logged as «unresolved».
// Real entry points over a temp state root: pickTrain (with the live claimTake) and tickLand.
//   C1: tick.lock held (a tick mid-run) → the composed train is taken
//   C2: a train.take appended mid-tick (after the tick's boardings snapshot) → the tick yields at the reservation (no landing row)
//   E1: claim.lock busy past its bounded wait → reason claim-busy · a single-lane claim at the take → reason lane-claimed
//   E2: a re-gate in flight → reason receipt-regate · stays queued
//   U1: all of the above with no «unresolved» reason left in the intake rows
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { localGitLatestPath, type LocalGitLatestState } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { resolveCars, type LivePaths } from '../../../land-graph/train/live.js';
import { liveClaimTake } from '../../../cli/land-train-cli.js';
import { acquireLock, readLedger, tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import { parseQueue, pickTrain, type QueueLine, type ServeDeps } from '../../../land-graph/train/queue.js';
import type { SimWorldScenario } from '../types.js';

/**
 * E2 world: the REAL resolveCars receipt-regate branch feeding the REAL pickTrain. Only the outer edges are stand-ins — a tiny git
 * repo (the PR head) · the shared PR-head snapshot · an older GREEN receipt on a head main cannot measure (unreadable PR-owned diff →
 * classifyTrainPregateCarry «regate») · no receipt desk (rehome null) · GitHub reads (prNow/listPrs) as plain functions.
 */
export async function regateWorld(root: string, pr: number) {
  const repo = join(root, 'repo'); mkdirSync(repo, { recursive: true });
  const git = (...args: string[]) => {
    const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'sim', GIT_AUTHOR_EMAIL: 'sim@example.test', GIT_COMMITTER_NAME: 'sim', GIT_COMMITTER_EMAIL: 'sim@example.test' } });
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  git('init', '-q', '-b', 'main'); writeFileSync(join(repo, 'a.txt'), 'a\n'); git('add', 'a.txt'); git('commit', '-qm', 'base');
  const mainSha = git('rev-parse', 'HEAD'); git('update-ref', 'refs/remotes/origin/main', mainSha);
  writeFileSync(join(repo, 'b.ts'), 'export const b = 1;\n'); git('add', 'b.ts'); git('commit', '-qm', 'pr');
  const head = git('rev-parse', 'HEAD');
  const oldHead = 'e'.repeat(40); // a GREEN receipt on a head this repo does not have → the carry is unmeasured → regate
  const state = join(root, 'state'); mkdirSync(join(state, 'land-graph'), { recursive: true });
  const snap: LocalGitLatestState = { v: 1, slug: null, repo, mainRef: 'refs/remotes/origin/main', mainSha, prRefPrefix: 'refs/remotes/origin/pr',
    prHeads: { [String(pr)]: head }, lastOkAt: Date.now() - 1000, lastTryAt: Date.now() - 1000, lastError: null, lastFailure: null,
    lastRecovery: null, refreshes: 1, failures: 0 };
  const snapPath = localGitLatestPath(state, { slug: null, cwd: repo }); mkdirSync(dirname(snapPath), { recursive: true });
  writeFileSync(snapPath, `${JSON.stringify(snap)}\n`);
  const greenDir = join(state, 'RES', 'evidence', 'PREGATE-GREEN');
  const rdir = join(greenDir, `${pr}-${oldHead.slice(0, 12)}-sim`); mkdirSync(rdir, { recursive: true });
  writeFileSync(join(rdir, 'receipt.json'), JSON.stringify({ pr, head: oldHead, status: 'LIGHT_PASS_NOT_FULL_GATE', host: 'sim',
    focused: ['b.test.ts'], steps: [{ name: 'focused', exit: 0 }] }));
  const paths: LivePaths = { seatState: state, repo, tools: state, stateRoot: state, ledgerFile: join(state, 'land-graph', 'train.jsonl'),
    predictorFile: join(state, 'land-graph', 'train-predictor.json'), knowhowFile: join(state, 'K.md'), landLock: join(state, 'land-graph', 'land.lk'), greenDir };
  const info: PrInfo = { number: pr, head, base: 'main', draft: false, state: 'OPEN', title: `feat: regate #${pr}`, author: 'HAND-100', files: ['b.ts'], headRef: `h/${pr}` };
  const d: LandDeps = { now: () => new Date(), stateRoot: state, mode: 'live', slots: 1, listPrs: async () => [info], prNow: async (n) => (n === pr ? info : null),
    receipt: () => null, olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
    land: async () => ({ rc: 0, text: '' }), post: () => {}, record: () => {} };
  const rows: Record<string, unknown>[] = [];
  const strikes: string[] = [];
  let lines: QueueLine[] = parseQueue(String(pr));
  const deps: ServeDeps = {
    queue: { read: () => lines, take: (t) => { lines = lines.filter((l) => !t.includes(l.pr)); }, requeue: () => {} },
    resolve: (prs) => resolveCars(prs, paths, d, undefined, () => null, { ledger: (e) => { rows.push(e); }, rehome: null }),
    ledger: (e) => { rows.push(e); }, runTrain: async () => { throw new Error('unused'); }, wait: async () => {},
    breaker: { blockedUntil: () => 0, clear: () => {}, strike: (subject: string) => { strikes.push(subject); return { count: 1, backoff: false, until: 0, cardNow: false }; } } as unknown as ServeDeps['breaker'],
  };
  const took = await pickTrain(deps, policy, new Set(), new Set());
  return { paths, d, head, took, rows, strikes, queued: lines.map((l) => l.pr) };
}

const policy = parseLandTrainPolicy(readFileSync(new URL('../../../../graphs/policies/land-train.yaml', import.meta.url), 'utf8'));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-TRAIN-QUEUE-RESOLUTION-CLAIM-BUSY-PROOF',
  title: 'The train takes a composed train while a land tick runs · the tick yields to a train take · every omission is named',
  async run(ctx) {
    const base = 47000 + ctx.seed * 10;
    const car = (pr: number): Car => ({ pr, head: String(pr % 10).repeat(40), files: [`src/cb/${pr}.ts`], changedLines: 1, priorRefusals: 0, receipt: 'GREEN' });
    const bad: string[] = [];
    const intakeRows: Record<string, unknown>[] = [];
    const root = (id: string) => { const r = join(ctx.universeRoot, `${id}-s${ctx.seed}`); mkdirSync(join(r, 'land-graph'), { recursive: true }); return r; };
    const serve = (r: string, prs: number[], resolve: ServeDeps['resolve'], lock?: { tries: number }) => {
      let lines: QueueLine[] = parseQueue(prs.join('\n'));
      const rows: Record<string, unknown>[] = [];
      const deps: ServeDeps = {
        queue: { read: () => lines, take: (t) => { lines = lines.filter((l) => !t.includes(l.pr)); }, requeue: () => {} },
        resolve,
        ledger: e => {
          rows.push(e);
          intakeRows.push(e);
          appendFileSync(join(r, 'land-graph', 'train.jsonl'), JSON.stringify({ ...e, at: new Date().toISOString() }) + '\n');
        },
        runTrain: async () => { throw new Error('unused'); }, wait: async () => {},
        claimTake: liveClaimTake(r, lock),
      };
      return { deps, rows, lines: () => lines.map((l) => l.pr) };
    };
    const reasons = (rows: Record<string, unknown>[]) => rows.filter((e) => e.event === 'train.intake-skip')
      .flatMap((e) => (e.skipped as { pr: number; reason?: string }[]).map((s) => `${s.pr}:${s.reason ?? '-'}`));
    const [a, b] = [base + 1, base + 2];

    { // C1
      const r = root('c1'); const tick = acquireLock(r)!;
      try {
        const s = serve(r, [a, b], async () => ({ cars: [car(a), car(b)], skipped: [] }));
        const took = (await pickTrain(s.deps, policy, new Set(), new Set())).map((c) => c.pr);
        if (took.join() !== `${a},${b}` || s.lines().length || !s.rows.some(e => e.event === 'train.take' && String(e.prs) === took.join())) bad.push(`C1 took [${took}] want [${a},${b}] while tick.lock held`);
        ctx.recorder.event('train.claim.c1', { took });
      } finally { tick(); }
    }
    { // E1 claim-busy
      const r = root('e1'); const hold = acquireLock(r, Date.now(), undefined, 'claim.lock')!;
      try {
        const s = serve(r, [a, b], async () => ({ cars: [car(a), car(b)], skipped: [] }), { tries: 1 });
        const took = await pickTrain(s.deps, policy, new Set(), new Set());
        const got = reasons(s.rows).join(' ');
        if (took.length || got !== `${a}:claim-busy ${b}:claim-busy` || s.lines().length !== 2) bad.push(`E1 busy claim: took ${took.length} · «${got}» · queued ${s.lines().length}`);
      } finally { hold(); }
    }
    { // E1 lane-claimed
      const r = root('e1b');
      appendFileSync(join(r, 'land-graph', 'ledger.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), mode: 'live', event: 'landing', pr: a, head: car(a).head })}\n`);
      const s = serve(r, [a, b], async () => ({ cars: [car(a), car(b)], skipped: [] }));
      const took = (await pickTrain(s.deps, policy, new Set(), new Set())).map((c) => c.pr);
      const got = reasons(s.rows).join(' ');
      if (took.join() !== `${b}` || got !== `${a}:lane-claimed`) bad.push(`E1 lane claim: took [${took}] · «${got}»`);
      // A departure fence applies only to cars the claim check actually offered.
      const mixed = serve(r, [a, b], s.deps.resolve);
      const fenced = await pickTrain(mixed.deps, policy, new Set(), new Set(), undefined, undefined, () => false);
      const skips = reasons(mixed.rows).join(' ');
      if (fenced.length || skips !== `${a}:lane-claimed ${b}:fenced` || mixed.lines().join() !== `${a},${b}`)
        bad.push(`E1 mixed claim: ${skips} · queued [${mixed.lines()}]`);
    }
    { // E2 receipt-regate — the real resolveCars branch through pickTrain
      const w = await regateWorld(root('e2'), a);
      intakeRows.push(...w.rows);
      const got = reasons(w.rows).join(' ');
      const regateRow = w.rows.some((e) => e.event === 'train.receipt-regate' && e.pr === a);
      if (w.took.length || got !== `${a}:receipt-regate` || w.queued.join() !== `${a}` || w.strikes.length || !regateRow)
        bad.push(`E2 regate: took ${w.took.length} · «${got}» · queued [${w.queued}] · strikes ${w.strikes.length} · regate row ${regateRow}`);
      // The next resolution can already see a landing. Even without a parking callback the line must survive.
      appendFileSync(join(w.d.stateRoot, 'land-graph', 'ledger.jsonl'), JSON.stringify({ at: w.d.now().toISOString(), mode: 'live', event: 'landing', pr: a, head: w.head }) + '\n');
      const early = serve(w.d.stateRoot, [a], prs => resolveCars(prs, w.paths, w.d));
      await pickTrain(early.deps, policy, new Set(), new Set());
      if (reasons(early.rows).join() !== `${a}:lane-claimed` || early.lines().join() !== String(a))
        bad.push(`E1 resolve claim: ${reasons(early.rows)} · queued [${early.lines()}]`);
      ctx.recorder.event('train.claim.e2', { got, queued: w.queued });
    }
    { // C2 tick yields
      const r = root('c2');
      const pr = (n: number): PrInfo => ({ number: n, head: String(n % 10).repeat(40), base: 'main', draft: false, state: 'OPEN',
        title: `feat: claim-busy #${n}`, author: 'HAND-100', files: [`src/cb/${n}.ts`], headRef: `h/${n}` });
      const prs = [pr(a), pr(b)];
      const rcpt = (p: PrInfo): Receipt => ({ dir: `/sim/PREGATE-GREEN/${p.number}-sim`, head: p.head, host: 'sim', focused: [`src/cb/${p.number}.test.ts`], rawDir: '', focusedExit: 0, grade: 'L2' });
      const landed: number[] = [];
      const train = serve(r, [a], async () => ({ cars: [car(a)], skipped: [] }));
      const deps: LandDeps = {
        now: () => new Date(), stateRoot: r, mode: 'live', slots: 4,
        listPrs: async () => prs,
        prNow: async n => {
          if (n === a && train.lines().length) await pickTrain(train.deps, policy, new Set(), new Set());
          return prs.find(p => p.number === n) ?? null;
        },
        receipt: (n, head) => { const p = prs.find((x) => x.number === n); return p && p.head === head ? rcpt(p) : null; },
        olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
        land: async (p) => { landed.push(p.number); return { rc: 0, text: 'merged' }; },
        post: () => {}, record: () => {},
      };
      const out = await tickLand(deps);
      const rows = readLedger(r);
      const yielded = out.decisions.some((d) => d.pr === a && d.action === 'wait' && d.why.includes('boarded on a land train'));
      const aLanding = rows.some((x) => x.pr === a && x.event === 'landing');
      const bLanding = rows.some((x) => x.pr === b && x.event === 'landing');
      if (!yielded || aLanding || !bLanding || landed.includes(a)) bad.push(`C2 tick: yielded ${yielded} · landing #${a} ${aLanding} · landing #${b} ${bLanding} · landed [${landed}]`);
      ctx.recorder.event('train.claim.c2', { yielded, aLanding, bLanding });
    }
    // U1: no «unresolved» left
    if (JSON.stringify(intakeRows).includes('"unresolved"')) bad.push('U1 an intake row still says unresolved');
    return bad.length ? { ok: false, reason: 'a lane claim or an intake omission misbehaved', diff: bad.join('\n') } : { ok: true };
  },
}];
