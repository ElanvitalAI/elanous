import { indexSceneRequests } from '../../../kit/requirement-judge/scene-requests.js';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { launchKey, parseJobKinds } from '../../../kit/gate-desk/index.js';
import { runTick, type ButlerPorts, type ButlerView, type DeskJobView } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { SceneHeadUnavailable } from '../../../kit/requirement-judge/sim-evidence-scenes.js';
import type { SimWorldScenario } from '../types.js';

const first = 101, second = 102;
const h1 = 'a'.repeat(40), h2 = 'b'.repeat(40), h3 = 'c'.repeat(40);
const scene = 'RTU-CACHE-LRU', world = 'worker';
const modulePath = 'src/ux-sim/sim-world/worker/remote-test-universe.ts';
const ownChange = "commit abc of #101 is not this head's PR-own change";

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SCENE-ASK-GOES-WHERE-IT-CAN-RUN',
  title: 'A refused scene ask goes to the next home',
  async run(ctx) {
    let serial = 0;
    const make = (name: string, red = false, third = false, multiple = false) => {
      const id = `ASK-${name}`;
      const cell: CellIn = { id, title: id, status: 'yellow', owner: 'TC', evidence: `#101 merged · #102 merged${third ? ' · #103 merged' : ''}`, doneCriterion: `${scene}${multiple ? " RTU-SAME-SHA" : ""} sim green` };
      const fact = (pr: number, head: string): PrFacts => ({ pr, merged: true, landedHead: head, ledgerHead: head, files: [modulePath], securityFindings: [],
        binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] },
        receipt: { head, dir: 'fixture', focusedFiles: 1, focused: { pass: 1, fail: 0 }, grade: 'L2', focusedExit: 0 } });
      const facts = new Map([[first, fact(first, h1)], [second, fact(second, h2)]]);
      if (third) facts.set(103, fact(103, h3));
      const asked: Array<Readonly<Record<string, string>>> = [];
      let results: DeskJobView[] = [];
      let clock = Date.parse('2026-12-25T00:00:00Z');
      let mainText = 'export const fixture = 1;';
      const texts = new Map<string, string | null>([[h1, mainText], [h2, mainText], [h3, mainText]]);
      const unreadable = new Set<string>();
      const record = { world, scenario: scene, engine: 'graph', seed: 1, verdict: 'regression', expected: 'green', actual: 'red', diffFirstLine: 'failed', observedReason: 'failed', dir: 'fixture', wallMs: 1 };
      const memory = fileMemory(join(ctx.universeRoot, `${name}-${++serial}`));
      const ports: ButlerPorts = {
        memory, merged: new Set(facts.keys()),
        ...(name === 'limited' ? { doorHoldMs: 0 } : {}),
        readCell: () => cell, freshFacts: () => facts, sign: () => { throw new Error('must not sign'); },
        post: () => null, answerHand: () => null, escalateHand: () => null, expireHolds: () => [],
        cellReviewContext: { repo: process.cwd(), stateRoot: ctx.universeRoot, main: 'HEAD' },
        simSourceAt: (head, path, pr) => { if (unreadable.has(head)) throw new SceneHeadUnavailable(head, pr, 'cannot fetch'); return path === modulePath ? head === 'HEAD' ? mainText : texts.get(head) ?? null : null; },
        simSummaries: () => red ? [{ runId: `101-${h1.slice(0, 12)}-s1-${scene}`, summary: { scenarios: [record] } }] as never : [],
        desk: { submit: (_kind, params) => { asked.push({ ...params }); return { key: `job-${asked.length}`, status: 'queued', reused: false, requeued: false, attempt: 1 }; }, collect: () => { const got = results; results = []; return got; } },
      };
      const tick = async () => {
        const view: ButlerView = { now: new Date(clock), version: '0.4.27', build: 'f'.repeat(40), cells: [cell], prFacts: facts, holds: [], blocks: [], hands: [] };
        clock += 60_000;
        return runTick(view, ports);
      };
      const finish = (index: number, reason = ownChange, rc = -1, status = 'done') => { results.push({ key: `job-${index + 1}`, kind: 'sim-scene', status, attempt: 1, params: asked[index]!, result: { rc, outTail: reason } }); };
      return { tick, finish, asked, texts, unreadable, facts, memory, setMain: (text: string) => { mainText = text; } };
    };
    const errors: string[] = [];
    const check = (row: string, part: string, observed: unknown, expected: unknown) => {
      if (JSON.stringify(observed) !== JSON.stringify(expected)) errors.push(`${row} ${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
    };
    const limited = make('limited');
    await limited.tick();
    await limited.tick();
    check('E1', 'per cell cap', limited.asked.map(x => x.pr), ['101']);
    if (errors.length) return { ok: false, diff: errors[0]! };
    const route = make('route');
    await route.tick();
    check('C1', 'first home', route.asked.map(x => x.pr), ['101']);
    if (errors.length) return { ok: false, diff: errors[0]! };
    route.finish(0);
    await route.tick();
    check('U1', 'next tick asks the other home once', route.asked.map(x => x.pr), ['101', '102']);
    if (errors.length) return { ok: false, diff: errors[0]! };
    const doorAfterAnswer = route.memory.readState().door?.['ASK-route']?.fp;
    if (errors.length) return { ok: false, diff: errors[0]! };
    await route.tick();
    check('C1', 'door fingerprint on the next tick', route.memory.readState().door?.['ASK-route']?.fp, doorAfterAnswer);
    if (errors.length) return { ok: false, diff: errors[0]! };
    check('C1', 'one ask per home and head', route.asked.map(x => x.pr), ['101', '102']);
    if (errors.length) return { ok: false, diff: errors[0]! };
    route.finish(1);
    const exhausted = await route.tick();
    const why = exhausted.signRefused.find(x => x.cell === 'ASK-route')?.why ?? '';
    check('C1', 'exhausted homes and reasons', ['#101', '#102', ownChange].every(x => why.includes(x)), true);
    if (errors.length) return { ok: false, diff: errors[0]! };
    await route.tick();
    check('C1', 'exhausted homes stay quiet', route.asked.map(x => x.pr), ['101', '102']);
    if (errors.length) return { ok: false, diff: errors[0]! };
    route.setMain('export const fixture = 2;');
    route.texts.set(h1, 'export const fixture = 2;');
    await route.tick();
    check('C1', 'changed main text opens the homes', route.asked.map(x => x.pr), ['101', '102', '101']);
    if (errors.length) return { ok: false, diff: errors[0]! };
    const changedDuringAsk = make('changed-during-ask');
    await changedDuringAsk.tick();
    changedDuringAsk.setMain('export const fixture = 2;');
    changedDuringAsk.texts.set(h1, 'export const fixture = 2;');
    changedDuringAsk.finish(0);
    await changedDuringAsk.tick();
    check('C1', 'main changed before the answer: asked heads', changedDuringAsk.asked.map(x => x.pr), ['101', '101']);
    if (errors.length) return { ok: false, diff: errors[0]! };
    const kind = parseJobKinds(readFileSync('graphs/policies/job-kinds.yaml', 'utf8')).kinds.get('sim-scene')!;
    check('C1', 'desk keys for the two scene texts', launchKey(kind, changedDuringAsk.asked[0]!) === launchKey(kind, changedDuringAsk.asked[1]!), false);
    if (errors.length) return { ok: false, diff: errors[0]! };
    const mixed = make('mixed', false, false, true);
    await mixed.tick();
    const firstScene = mixed.asked.findIndex(x => x.scene === scene && x.pr === '101');
    mixed.finish(firstScene);
    await mixed.tick();
    const secondScene = mixed.asked.findIndex(x => x.scene === scene && x.pr === '102');
    mixed.finish(secondScene);
    const priorOther = mixed.asked.filter(x => x.scene === 'RTU-SAME-SHA').length;
    const mixedEnd = await mixed.tick();
    check('C1', 'other scene asks after both heads refused', mixed.asked.filter(x => x.scene === 'RTU-SAME-SHA').length, priorOther + 1);
    if (errors.length) return { ok: false, diff: errors[0]! };
    check('C1', 'refusal names the exhausted scene', (mixedEnd.signRefused[0]?.why ?? '').includes(`No scene home remains for ${world}/${scene}`), true);
    if (errors.length) return { ok: false, diff: errors[0]! };
    const headChanged = make('head-changed');
    await headChanged.tick(); headChanged.finish(0); await headChanged.tick(); headChanged.finish(1); await headChanged.tick();
    headChanged.facts.set(first, { ...headChanged.facts.get(first)!, landedHead: h3, ledgerHead: h3 });
    await headChanged.tick();
    check('C1', 'changed head opens its home', headChanged.asked.map(x => x.pr), ['101', '102', '101']);
    if (errors.length) return { ok: false, diff: errors[0]! };
    const different = make('different', false, true);
    different.texts.set(h2, 'export const older = 1;');
    await different.tick(); different.finish(0); await different.tick();
    check('C1', 'the next home has main scene text', different.asked.map(x => x.pr), ['101', '103']);
    if (errors.length) return { ok: false, diff: errors[0]! };
    const absent = make('absent');
    await absent.tick();
    absent.texts.set(h1, null);
    absent.finish(0, 'scene not found', 1);
    await absent.tick();
    check('C1', 'a scene absent from the head moves to the next home', absent.asked.map(x => x.pr), ['101', '102']);
    if (errors.length) return { ok: false, diff: errors[0]! };
    const unavailable = make('unavailable');
    await unavailable.tick();
    unavailable.unreadable.add(h1);
    unavailable.finish(0, `head ${h1.slice(0, 12)} unreadable`);
    await unavailable.tick();
    check('C1', 'an unfetchable head moves to the next home', unavailable.asked.map(x => x.pr), ['101', '102']);
    if (errors.length) return { ok: false, diff: errors[0]! };
    unavailable.finish(1);
    const unavailableEnd = await unavailable.tick();
    check('C1', 'unfetchable homes also end with a refusal', (unavailableEnd.signRefused[0]?.why ?? '').includes('No scene home remains'), true);
    if (errors.length) return { ok: false, diff: errors[0]! };
    const failed = make('failed');
    await failed.tick();
    failed.finish(0, ownChange, 1, 'failed');
    await failed.tick();
    check('C1', 'a desk refusal moves to the next home', failed.asked.map(x => x.pr), ['101', '102']);
    if (errors.length) return { ok: false, diff: errors[0]! };
    const red = make('red', true);
    await red.tick();
    check('E1', 'red was asked at the original home', red.asked.map(x => x.pr), ['101']);
    if (errors.length) return { ok: false, diff: errors[0]! };
    red.finish(0, ownChange, 1);
    await red.tick();
    check('E1', 'red is not asked at another home', red.asked.map(x => x.pr), ['101']);
    if (errors.length) return { ok: false, diff: errors[0]! };
    const unmeasured = make('unmeasured');
    await unmeasured.tick(); unmeasured.finish(0, ownChange, 1); await unmeasured.tick();
    check('E1', 'an unmeasured answer is not asked elsewhere', unmeasured.asked.map(x => x.pr), ['101']);
    if (errors.length) return { ok: false, diff: errors[0]! };
    const sent: Record<string, string> = { 'scene-home:["BULK-1","worker","RTU-CACHE-LRU","101","head","hash"]': 'no', 'sim-request:BULK-1:old': 'sent', unrelated: 'sent' };
    let walks = 0;
    const counted = new Proxy(sent, { ownKeys(target) { walks++; return Reflect.ownKeys(target); } });
    const indexed = indexSceneRequests(counted);
    const initialWalks = walks;
    for (let n = 0; n < 6500; n++) { indexed.forCell(`BULK-${n}`); indexed.requests.has(`BULK-${n}`); }
    check('E1', 'sent key walks after 6500 cell lookups', walks, initialWalks);
    if (errors.length) return { ok: false, diff: errors[0]! };
    check('E1', 'scene names read from sent keys', [...indexed.forCell('BULK-1')], [`${world}/${scene}`]);
    if (errors.length) return { ok: false, diff: errors[0]! };
    check('E1', 'older request key read from sent keys', indexed.requests.has('BULK-1'), true);
    if (errors.length) return { ok: false, diff: errors[0]! };
    indexed.addHome('BULK-2', world, scene);
    check('E1', 'scene name after a new refusal', [...indexed.forCell('BULK-2')], [`${world}/${scene}`]);
    if (errors.length) return { ok: false, diff: errors[0]! };
    const cells = new Map<string, CellIn>();
    const facts = new Map<number, PrFacts>();
    for (let n = 0; n < 41; n++) {
      const id = `BULK-${n}`, pr = 200 + n;
      cells.set(id, { id, title: id, status: 'yellow', owner: 'TC', evidence: `#${pr} merged`, doneCriterion: `${scene} sim green` });
      facts.set(pr, { pr, merged: true, landedHead: h1, files: [modulePath], securityFindings: [],
        binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] },
        receipt: { head: h1, dir: 'fixture', focusedFiles: 1, focused: { pass: 1, fail: 0 }, grade: 'L2', focusedExit: 0 } });
    }
    let asks = 0;
    const bulkPorts: ButlerPorts = { memory: fileMemory(join(ctx.universeRoot, 'bulk')), merged: new Set(facts.keys()),
      readCell: id => cells.get(id) ?? null, freshFacts: () => facts, sign: () => { throw new Error('must not sign'); },
      post: () => null, answerHand: () => null, escalateHand: () => null, expireHolds: () => [],
      simSourceAt: (_head, path) => path === modulePath ? 'export const fixture = 1;' : null, simSummaries: () => [],
      desk: { submit: () => ({ key: `job-${++asks}`, status: 'queued', reused: false, requeued: false, attempt: 1 }), collect: () => [] } };
    const countMainReads = async (board: CellIn[], name: string) => {
      const memory = fileMemory(join(ctx.universeRoot, name));
      const state = memory.readState();
      state.version = '0.4.27';
      state.sent[`scene-home:${JSON.stringify(['BULK-0', world, scene, '200', h1, 'old-hash'])}`] = 'refused';
      memory.writeState(state);
      let reads = 0;
      const ports: ButlerPorts = { ...bulkPorts, memory, cellReviewContext: { repo: process.cwd(), stateRoot: ctx.universeRoot, main: 'HEAD' },
        simSourceAt: (head, path) => { if (head === 'HEAD' && path === modulePath && new Error().stack?.includes('homeUnavailable')) reads++; return path === modulePath ? 'export const fixture = 1;' : null; } };
      await runTick({ now: new Date('2026-12-25T00:00:00Z'), version: '0.4.27', build: 'f'.repeat(40), cells: board, prFacts: facts, holds: [], blocks: [], hands: [] }, ports);
      return reads;
    };
    const oneCellReads = await countMainReads([cells.get('BULK-0')!], 'reads-one');
    const allCellReads = await countMainReads([...cells.values()], 'reads-many');
    check('E1', 'main scene text reads during home checks', [oneCellReads > 0, allCellReads], [true, oneCellReads]);
    if (errors.length) return { ok: false, diff: errors[0]! };
    asks = 0;
    await runTick({ now: new Date('2026-12-25T00:00:00Z'), version: '0.4.27', build: 'f'.repeat(40), cells: [...cells.values()], prFacts: facts, holds: [], blocks: [], hands: [] }, bulkPorts);
    check('E1', 'per tick desk cap', asks, 40);
    if (errors.length) return { ok: false, diff: errors[0]! };
    return errors.length ? { ok: false, diff: errors[0]! } : { ok: true };
  },
}];
