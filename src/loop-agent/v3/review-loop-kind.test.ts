// REVIEW-LOOP-CLEAR-STALE — the review loop's settle also clears same-head results no run of this loop owns (a scale-out capsule ·
// a hand's `eln self review` · a run lost across a restart) and that carry no settle record. Synthetic doors · literal expectations
// (OPS-RULES 11) · the REAL result reader / triage writer over a temp review-results dir · LLM 0 · no network.
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { loadCard } from '../card.js';
import { agentHome, fileAgentMemory } from '../memory.js';
import { tickAgent } from '../runtime.js';
import { withPolicies } from '../policy-context.js';
import type { AgentBody, BodyCtx, Observation } from '../runtime.js';
import { createReviewLoopBody, liveReviewLoopDeps, readReviewResultView, triagePath, writeTriageFile, type ReviewLoopDeps } from './review-loop-kind.js';
import { emptyReviewLoopState, readReviewLoopState, writeReviewLoopState } from '../../kit/review-loop/index.js';
import { loadReviewMixPolicy, reviewerModel, type ReviewDecision } from '../../kit/review-mix/index.js';

const policies = loadCard('review-loop').policies;
const now = new Date('2027-01-04T01:00:00Z');
const headOf = (pr: number, gen = 'ab') => `${pr.toString(16).padStart(8, '0')}${gen.repeat(16)}`;
const k = (pr: number, head: string) => `${pr}@${head.slice(0, 12)}`;
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function world(waits: Array<{ pr: number; head: string }>, o: { throwFor?: number; freeSlots?: number; unreadableLedger?: boolean; refuseStart?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'review-loop-clear-stale-')); dirs.push(root);
  const stateRoot = join(root, 'state'); const results = join(root, 'review-results'); mkdirSync(results, { recursive: true });
  const rows = waits.map((w, i) => ({ at: new Date(now.getTime() - (10 - i) * 60_000).toISOString(), pr: w.pr, head: w.head, event: 'decision', cls: 'review-required' }));
  const started: number[] = []; const triaged: string[] = [];
  const dec = (pr: number): ReviewDecision => ({ pr, primary: 'terra', reviewer: null, order: ['terra'], fallback: [], blocked: {}, claudeAccount: null, env: {}, slot: 0, total: 1, fingerprint: '', line: '' });
  const deps: ReviewLoopDeps = {
    landRows: () => o.unreadableLedger ? null : rows,
    decide: dec,
    freeSlots: () => o.freeSlots ?? 4,
    result: (pr, head) => { if (pr === o.throwFor) throw new Error('corrupt review result (synthetic)'); return readReviewResultView(results, pr, head); },
    alive: () => false,
    logTail: () => '',
    start: pr => { if (o.refuseStart) return { ok: false, why: 'synthetic slot refusal' }; started.push(pr); return { ok: true, token: `t${pr}`, pid: 7000 + started.length }; },
    release: () => {},
    heartbeat: () => {},
    stop: () => true,
    writeTriage: (pr, head, row) => { triaged.push(k(pr, head)); return writeTriageFile(results, pr, head, row, 'loop:review-loop'); },
    post: () => null,
  };
  const card = loadCard('review-loop');
  const home = agentHome(stateRoot, 'review-loop');
  const body: AgentBody = createReviewLoopBody({ stateRoot, card }, deps);
  // a saved ACP review as `eln self review` writes it (the requested route ⊕ the responder's own model id · kit/resource-facts)
  const model = reviewerModel('claude-acp', loadReviewMixPolicy());
  const save = (pr: number, head: string, verdict: string, extra: Record<string, unknown> = {}) =>
    writeFileSync(join(results, `pr-${pr}-${head.slice(0, 12)}.json`), JSON.stringify({ reviewed: true, verdict, headCommit: head, reviewer: 'claude-acp', model, respondedModel: `claude-${model}`, mustFix: ['이름 바꾸기'], shouldFix: [], ...extra }));
  const tick = () => withPolicies(policies, async () => {
    const ctx = { now, card } as unknown as BodyCtx;
    const obs = await body.observe(ctx) as Observation;
    const planned = body.plan(obs, ctx);
    const lines: string[] = [];
    for (const p of planned) lines.push((await body.actions[p.action]!.run(p.target ?? '', { ...ctx, obs, by: 'test' })).line);
    return { obs, planned: planned.map(p => `${p.action}:${p.target}`), lines };
  });
  return { tick, save, results, home, started, triaged, body, card, stateRoot, deps, state: () => readReviewLoopState(home) };
}

test('missing land ledger is unreadable rather than an empty queue', () => {
  const root = mkdtempSync(join(tmpdir(), 'review-loop-missing-ledger-')); dirs.push(root);
  const deps = liveReviewLoopDeps({ stateRoot: root, card: loadCard('review-loop') });
  expect(deps.landRows()).toBeNull();
});

test('unreadable ledger is recorded in tick observation', async () => {
  const w = world([], { unreadableLedger: true });
  const { obs } = await w.tick();
  expect(obs.unreadable).toContain('land-graph ledger unreadable');
  expect(w.started).toEqual([]);
});

test('retry-exhausted wait remains visible after its incident has been recorded', async () => {
  const pr = 51101; const head = headOf(pr); const key = k(pr, head);
  const w = world([{ pr, head }]);
  const state = w.state();
  state.retries[key] = 2;
  state.retryFailedAt = { [key]: now.toISOString() };
  state.incidents.push(key);
  writeReviewLoopState(w.home, state);
  const { obs, planned } = await w.tick();
  expect(planned).toEqual([]);
  expect(obs.kpi).toBe(1);
  expect(obs.facts.some(line => line.includes(`#${pr}`) && line.includes('결과 없는 리뷰 2회'))).toBe(true);
  expect(obs.incidents ?? []).toEqual([]);
});

test('a refused start leaves its reason in the action result', async () => {
  const pr = 51100;
  const w = world([{ pr, head: headOf(pr) }], { refuseStart: true });
  const tick = await w.tick();
  expect(w.started).toEqual([]);
  expect(tick.lines.some(line => line.includes('synthetic slot refusal'))).toBe(true);
});

test('a tick persists a refused review and its reason in the case ledger', async () => {
  const pr = 51102;
  const w = world([{ pr, head: headOf(pr) }], { refuseStart: true });
  const memory = fileAgentMemory(w.stateRoot, w.card.id, w.card.supervisor);
  await tickAgent(w.card, w.body, { memory, post: () => null, beat: () => {}, speak: () => {}, llm: null }, now, { policies });
  const cases = readFileSync(join(w.home, 'cases.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  expect(cases.some(row => row.kind === 'act' && row.subject.includes(String(pr)) && row.why.includes('synthetic slot refusal'))).toBe(true);
  expect(w.started).toEqual([]);
});

test('five waiting PRs with no free slot stay visible with a rejection reason', async () => {
  const waits = [51111, 51112, 51113, 51114, 51115].map(pr => ({ pr, head: headOf(pr) }));
  const w = world(waits, { freeSlots: 0 });
  const { obs, planned } = await w.tick();
  expect(planned).toEqual([]);
  expect(w.started).toEqual([]);
  expect(obs.subjects.map(s => s.summary)).toEqual(waits.map(wait => `#${wait.pr} @${wait.head.slice(0, 12)} 미발사: 빈 슬롯 0`));
});
test('same ledger records five waiting targets after over-cap notes have already been sent', async () => {
  const waits = [51301, 51302, 51303, 51304, 51305].map(pr => ({ pr, head: headOf(pr) }));
  const w = world(waits);
  const state = w.state();
  state.overCapNoted = waits.map(x => k(x.pr, x.head));
  writeReviewLoopState(w.home, state);
  const body = createReviewLoopBody({ stateRoot: w.stateRoot, card: w.card }, { ...w.deps, overCap: () => 'synthetic over cap' });
  const memory = fileAgentMemory(w.stateRoot, w.card.id, w.card.supervisor);
  await tickAgent(w.card, body, { memory, post: () => null, beat: () => {}, speak: () => {}, llm: null }, now, { policies });
  const cases = readFileSync(join(w.home, 'cases.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const tick = cases.find(row => row.kind === 'tick');
  expect(tick.why).toContain('대상 5');
  expect(tick.why).toContain('행동 0/0');
  expect(w.state().kpi?.review_waiting).toBe(5);
});

test('synthetic waiting one tick records one target and one action', async () => {
  const pr = 51311; const w = world([{ pr, head: headOf(pr) }]);
  const body = createReviewLoopBody({ stateRoot: w.stateRoot, card: w.card }, { ...w.deps, overCap: () => 'synthetic over cap' });
  const memory = fileAgentMemory(w.stateRoot, w.card.id, w.card.supervisor);
  await tickAgent(w.card, body, { memory, post: () => 1, beat: () => {}, speak: () => {}, llm: null }, now, { policies });
  const cases = readFileSync(join(w.home, 'cases.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const tick = cases.find(row => row.kind === 'tick');
  expect(w.state().kpi?.review_waiting).toBe(1);
  expect(tick.why).toContain('대상 1');
  expect(tick.why).toContain('행동 1/1');
});

test('five waiting PRs dispatch in one tick with twelve free slots', async () => {
  const waits = [51101, 51102, 51103, 51104, 51105].map(pr => ({ pr, head: headOf(pr) }));
  const w = world(waits, { freeSlots: 12 });
  const tick = await w.tick();
  expect(w.started).toEqual(waits.map(w => w.pr));
  expect(tick.planned).toEqual(waits.map(w => `review:${k(w.pr, w.head)}`));
});

test('runtime dispatches five waiting PRs with twelve free slots', async () => {
  const waits = [51201, 51202, 51203, 51204, 51205].map(pr => ({ pr, head: headOf(pr) }));
  const w = world(waits, { freeSlots: 12 });
  const memory = fileAgentMemory(w.stateRoot, w.card.id, w.card.supervisor);
  await tickAgent(w.card, w.body, { memory, post: () => null, beat: () => {}, speak: () => {}, llm: null }, now, { policies });
  expect(w.started).toEqual(waits.map(w => w.pr));
});

describe('review loop settle — same-head older results without a settle record (REVIEW-LOOP-CLEAR-STALE)', () => {
  test('(a) a same-head FAIL result no run owns → settled on the next tick · triage file written (clear · no security) · no new review', async () => {
    const pr = 51001; const head = headOf(pr);
    const w = world([{ pr, head }]);
    w.save(pr, head, 'FAIL');
    const t = await w.tick();
    expect(t.planned).toEqual([`settle:${k(pr, head)}`]);
    expect(w.started).toEqual([]);
    expect(w.triaged).toEqual([k(pr, head)]);
    expect(JSON.parse(readFileSync(triagePath(w.results, pr, head), 'utf8')).verdict).toBe('clear');
    const row = w.state().settled[k(pr, head)]!;
    expect([row.verdict, row.disposition, row.reviewer, row.rejected.length]).toEqual(['FAIL', 'clear', 'claude-acp', 1]);
    expect(t.lines[0]).toContain('같은 head 옛 결과 정리');
    expect(readFileSync(join(w.home, 'verdicts.jsonl'), 'utf8').trim().split('\n').length).toBe(1);
    expect(t.obs.kpi).toBe(0);
  });

  test('(a2) a same-head PASS result → settled with no triage file (the land graph clears PASS itself) · security finding → author card', async () => {
    const a = 51011; const b = 51012; const ha = headOf(a); const hb = headOf(b);
    const w = world([{ pr: a, head: ha }, { pr: b, head: hb }]);
    w.save(a, ha, 'PASS', { mustFix: [] });
    w.save(b, hb, 'FAIL', { securityFindings: [{ securityClass: 'secrets', text: '토큰이 로그에 남음' }] });
    await w.tick();
    const s = w.state();
    expect([s.settled[k(a, ha)]?.disposition, s.settled[k(b, hb)]?.disposition]).toEqual(['clear', 'author-card']);
    expect(w.triaged).toEqual([]);
    expect(existsSync(triagePath(w.results, a, ha))).toBe(false);
  });

  test('(b) already settled → not settled again (no verdict row · no triage) on this tick nor the next', async () => {
    const pr = 51021; const head = headOf(pr);
    const w = world([{ pr, head }]);
    w.save(pr, head, 'FAIL');
    const first = await w.tick();
    const second = await w.tick();
    expect([first.planned, second.planned]).toEqual([[`settle:${k(pr, head)}`], []]);
    expect(w.triaged).toEqual([k(pr, head)]);
    expect(readFileSync(join(w.home, 'verdicts.jsonl'), 'utf8').trim().split('\n').length).toBe(1);
    // a settle record written by someone else before this tick → the loop leaves it alone
    const pr2 = 51022; const head2 = headOf(pr2);
    const w2 = world([{ pr: pr2, head: head2 }]);
    w2.save(pr2, head2, 'FAIL');
    const st = emptyReviewLoopState();
    st.settled[k(pr2, head2)] = { at: '2027-01-04T00:00:00Z', pr: pr2, head: head2, reviewer: 'terra', verdict: 'FAIL', disposition: 'clear', must: [], edge: [], rejected: [] };
    writeReviewLoopState(w2.home, st);
    expect((await w2.tick()).planned).toEqual([]);
    expect(w2.triaged).toEqual([]);
  });

  test('(c) a result of an OLD head is never settled onto the new head → the new head is reviewed', async () => {
    const pr = 51031; const oldHead = headOf(pr, 'cd'); const newHead = headOf(pr, 'ef');
    const w = world([{ pr, head: newHead }]);
    w.save(pr, oldHead, 'FAIL');
    // a file under the new head's name that carries the old headCommit (a copied / renamed file) is not the new head's result either
    writeFileSync(join(w.results, `pr-${pr}-${newHead.slice(0, 12)}.json`), JSON.stringify({ reviewed: true, verdict: 'PASS', headCommit: oldHead, reviewer: 'terra' }));
    const t = await w.tick();
    expect(t.planned).toEqual([`review:${k(pr, newHead)}`]);
    expect(w.state().settled).toEqual({});
    expect(w.triaged).toEqual([]);
    expect(w.started).toEqual([pr]);
  });

  test('(d) an unreadable result (reader throws) → kept unsettled with the reason · no review over it · no crash · KPI counts it', async () => {
    const bad = 51041; const ok = 51042; const hb = headOf(bad); const ho = headOf(ok);
    const w = world([{ pr: bad, head: hb }, { pr: ok, head: ho }], { throwFor: bad });
    w.save(bad, hb, 'FAIL'); w.save(ok, ho, 'FAIL');
    const t = await w.tick();
    expect(t.planned).toEqual([`settle:${k(ok, ho)}`]);
    expect(w.state().settled[k(bad, hb)]).toBeUndefined();
    expect(w.started).toEqual([]);
    expect(t.obs.facts.some(f => f.includes(`리뷰 결과 읽기 실패 → 정리·재리뷰 보류: #${bad} @${hb.slice(0, 12)} (corrupt review result (synthetic))`))).toBe(true);
    expect(t.obs.kpi).toBe(1);
    // a garbled JSON file is «no result» to the real reader (re-review the head), never a crash
    const g = 51043; const hg = headOf(g);
    const w2 = world([{ pr: g, head: hg }]);
    writeFileSync(join(w2.results, `pr-${g}-${hg.slice(0, 12)}.json`), '{"reviewed": tru');
    expect((await w2.tick()).planned).toEqual([`review:${k(g, hg)}`]);
  });
});

test('live admission releases failed log opens and retains spawned pid when command record fails', () => {
  const root = mkdtempSync(join(tmpdir(), 'review-loop-admission-')); dirs.push(root);
  const previous = process.env.ELANOUS_REVIEW_SLOT_ROOT;
  process.env.ELANOUS_REVIEW_SLOT_ROOT = join(root, 'slots');
  try {
    let spawns = 0;
    const deps = liveReviewLoopDeps({ stateRoot: join(root, 'state'), card: loadCard('review-loop') }, {
      reviewCap: () => 1,
      resolveRepo: () => ({ root: null, slug: null }),
      spawnReview: () => { spawns++; return { pid: 987654, unref: () => {} }; },
    });
    const failed = deps.start(51001, headOf(51001), 'terra', join(root, 'missing', 'review.log'));
    expect(failed.ok).toBe(false);
    expect(deps.freeSlots()).toBe(1);
    expect(spawns).toBe(0);
    const log = join(root, 'review.log');
    mkdirSync(`${log}.cmd`); // Force EISDIR only after the detached child exists.
    const started = deps.start(51001, headOf(51001), 'terra', log);
    expect(started.ok).toBe(true);
    if (!started.ok) throw new Error('expected child to remain tracked');
    expect(started.pid).toBe(987654);
    expect(started.token).toBeTruthy();
    expect(deps.freeSlots()).toBe(0);
    expect(deps.start(51002, headOf(51002), 'terra', join(root, 'other.log'))).toEqual({ ok: false, why: 'slot cap-full' });
    expect(spawns).toBe(1);
    deps.release(started.token, { test: true });
    expect(deps.freeSlots()).toBe(1);
  } finally {
    if (previous === undefined) delete process.env.ELANOUS_REVIEW_SLOT_ROOT;
    else process.env.ELANOUS_REVIEW_SLOT_ROOT = previous;
  }
});

test('tick persists the live run even when its command record cannot be written', async () => {
  const pr = 51200; const head = headOf(pr); const w = world([{ pr, head }]);
  const previous = process.env.ELANOUS_REVIEW_SLOT_ROOT;
  process.env.ELANOUS_REVIEW_SLOT_ROOT = join(w.stateRoot, 'slots');
  try {
    const live = liveReviewLoopDeps({ stateRoot: w.stateRoot, card: w.card }, {
      reviewCap: () => 1, resolveRepo: () => ({ root: null, slug: null }),
      spawnReview: () => ({ pid: 987655, unref: () => {} }),
    });
    w.deps.start = live.start.bind(live);
    const log = join(w.home, 'runs', `${k(pr, head).replace('@', '-')}-${now.getTime()}.log`);
    mkdirSync(`${log}.cmd`, { recursive: true });
    const tick = await w.tick();
    expect(tick.lines.some(line => line.includes('pid 987655'))).toBe(true);
    const run = w.state().runs[0]!;
    expect([run.pr, run.head, run.pid, run.log]).toEqual([pr, head, 987655, log]);
    expect(run.token).toBeTruthy();
    expect(live.freeSlots()).toBe(0);
    live.release(run.token, { test: true });
  } finally {
    if (previous === undefined) delete process.env.ELANOUS_REVIEW_SLOT_ROOT;
    else process.env.ELANOUS_REVIEW_SLOT_ROOT = previous;
  }
});

test('two separate ticks racing on one shared slot launch at most one review', async () => {
  const root = mkdtempSync(join(tmpdir(), 'review-loop-process-race-')); dirs.push(root);
  const moduleRoot = import.meta.dir;
  const script = join(root, 'tick.ts');
  writeFileSync(script, `
    import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
    import { join } from 'node:path';
    import { loadCard } from ${JSON.stringify(join(moduleRoot, '../card.ts'))};
    import { withPolicies } from ${JSON.stringify(join(moduleRoot, '../policy-context.ts'))};
    import { createReviewLoopBody, liveReviewLoopDeps } from ${JSON.stringify(join(moduleRoot, 'review-loop-kind.ts'))};
    const [root, id] = process.argv.slice(2); const pr = 52000 + Number(id);
    const head = String(pr).padStart(8, '0') + 'ab'.repeat(16);
    const stateRoot = join(root, 'state-' + id); const card = loadCard('review-loop');
    const live = liveReviewLoopDeps({stateRoot, card}, {reviewCap: () => 1, resolveRepo: () => ({root:null, slug:null}), spawnReview: () => ({pid: process.pid, unref: () => {}})});
    const deps = {...live, landRows: () => [{at:'2027-01-04T00:00:00Z',pr,head,event:'decision',cls:'review-required'}],
      decide: () => ({pr, primary:'terra', reviewer:null, order:['terra'], fallback:[], blocked:{}, claudeAccount:null, env:{}, slot:0, total:1, fingerprint:'', line:''}),
      judgeRequests: () => [], authorFamilies: () => [], result: () => null};
    const body = createReviewLoopBody({stateRoot, card}, deps);
    await withPolicies(${JSON.stringify(policies)}, async () => {
      const ctx = {now:new Date('2027-01-04T01:00:00Z'),card};
      const obs = await body.observe(ctx); const planned = body.plan(obs,ctx);
      writeFileSync(join(root, 'ready-' + id), JSON.stringify({free:live.freeSlots(), planned}));
      while (!existsSync(join(root, 'go'))) await Bun.sleep(5);
      const results = []; for (const p of planned) results.push(await body.actions[p.action].run(p.target ?? '', {...ctx,obs,by:'test'}));
      writeFileSync(join(root, 'result-' + id), JSON.stringify(results));
      while (!existsSync(join(root, 'done'))) await Bun.sleep(5);
    });
  `);
  const children = ['1', '2'].map(id => spawn(process.execPath, [script, root, id], {
    env: { ...process.env, ELANOUS_REVIEW_SLOT_ROOT: join(root, 'slots') }, stdio: ['ignore', 'ignore', 'pipe'],
  }));
  let errors = ''; for (const child of children) child.stderr!.on('data', chunk => { errors += String(chunk); });
  const waitFor = async (names: string[]) => {
    const deadline = Date.now() + 10_000;
    while (!names.every(name => existsSync(join(root, name)))) {
      if (Date.now() > deadline || children.some(c => c.exitCode !== null)) throw new Error(`children failed or timed out: ${errors}`);
      await Bun.sleep(10);
    }
  };
  try {
    await waitFor(['ready-1', 'ready-2']);
    for (const id of ['1', '2']) {
      const ready = JSON.parse(readFileSync(join(root, `ready-${id}`), 'utf8'));
      expect(ready.free).toBe(1);
      expect(ready.planned.map((p: { action: string }) => p.action)).toEqual(['review']);
    }
    writeFileSync(join(root, 'go'), '');
    await waitFor(['result-1', 'result-2']);
    const results = ['1', '2'].map(id => JSON.parse(readFileSync(join(root, `result-${id}`), 'utf8'))[0]);
    expect(results.filter(r => r.line.includes('pid '))).toHaveLength(1);
    expect(results.filter(r => /slot (cap-full|ledger-busy)/.test(r.line))).toHaveLength(1);
  } finally {
    writeFileSync(join(root, 'done'), '');
    await Promise.all(children.map(child => new Promise<void>(resolve => {
      if (child.exitCode !== null) return resolve();
      child.once('exit', () => resolve());
      setTimeout(() => { child.kill(); resolve(); }, 1000).unref();
    })));
  }
}, 20_000);

test('settling a successful fallback clears only the actual reviewer overload streak', async () => {
  const pr = 43690; // 출처: #43690 · fallback attribution regression.
  const head = headOf(pr);
  const w = world([{ pr, head }]);
  const state = w.state();
  const at = now.toISOString();
  state.runs.push({ pr, head, reviewer: 'claude-acp', token: null, pid: null, startedAt: at, attempt: 1, log: '' }); // 출처: #43690 · first attempt selected Claude.
  state.overload['claude-acp'] = { streak: 2, lastAt: at }; // 출처: #43690 · prior Claude streak at the test policy threshold.
  state.overload.terra = { streak: 2, lastAt: at }; // 출처: #43690 · Terra also has a prior streak.
  writeReviewLoopState(w.home, state);
  const model = reviewerModel('terra', loadReviewMixPolicy());
  w.save(pr, head, 'PASS', { reviewer: 'terra', model, respondedModel: model, fallback: 'Claude dispatch refused' });
  await w.tick();
  const settled = w.state();
  expect(settled.settled[k(pr, head)]?.reviewer).toBe('terra');
  expect(settled.overload['claude-acp']).toEqual(state.overload['claude-acp']);
  expect(settled.overload.terra?.streak).toBe(0); // 출처: #43690 · successful reviewer has no consecutive overloads.
});
