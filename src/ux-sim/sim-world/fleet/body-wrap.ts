// BODY-WRAP — the real graph, runner, ARG append and policy walk the steps around a body. The nine stops of 12-22 are replayed with the
// words the fleet recorded; whether a repair works is assumed (`cure`), so the count says which stops the graph can reach, not that a
// real body would succeed.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setOpsValue } from '../../../kit/ops-values/live.js';
import { bodyWrapLive, markFolder, restoreFolder, runBodyWrap, wrapLaunchEnv, WRAP_STEPS, type WrapAct, type WrapRow, type WrapStep } from '../../../worker/body-wrap.js';
import type { SimWorldScenario } from '../types.js';

const ALL: WrapAct[] = ['body', 'retry', 'seat', 'prepare', 'continue', 'evidence', 'collect'];
/** What the hook handed back before #50678: only passing tests, and a rule name that was not the cause. */
const UNNAMED = 'harvest-autopsy — push refused.\ntest scripts/ratchets/always-ratchets.test.ts test/rules-contract.test.ts\n(pass) feature maturity across surfaces > each existing PWA page has exactly one PWA grade [1.33ms]\nPOLICY-CONSTANTS: Move values to graphs/policies YAML and clamp on read.';
const NAMED = 'harvest-autopsy — push refused.\n(fail) sim > a rule this change breaks [2.10ms]';
interface Stop { readonly id: string; readonly step: WrapStep; readonly words: string; /** The act that would remove it; absent = none known. */ readonly cure?: WrapAct }
const NINE: readonly Stop[] = [
  { id: '17018', step: 'work', words: 'interim: budget exhausted after locating the defect — fix, scene, tests, commit and push still to do.', cure: 'continue' },
  { id: '17012', step: 'push', words: UNNAMED, cure: 'body' }, { id: '17013', step: 'push', words: UNNAMED, cure: 'body' },
  { id: '17023', step: 'push', words: UNNAMED, cure: 'body' }, { id: '17025', step: 'push', words: UNNAMED, cure: 'body' },
  { id: '17036', step: 'pr', words: 'Error: HQ shipment refused after 1 attempt(s); branch kept on sim-spot: shipment-peer-mismatch', cure: 'collect' },
  { id: '16974', step: 'pr', words: 'draft PR 생성 실패: base 브랜치 026d81f81c484f1f08d3f9562a2694f4612bd530 가 origin 에 없다 — 먼저 push 하거나 origin 브랜치를 base 로 지정하라', cure: 'prepare' },
  { id: '17014', step: 'push', words: 'workspace-requires-child-harness: subagent result not exported, security files changed: secret:src/secret/static-lease.ts', cure: 'body' },
  { id: '16989', step: 'work', words: 'implement-abort=no-diff' },
];
/** One stop. The cure works when it is applied; a body can only repair an error it is shown. */
async function walk(stops: Stop | readonly Stop[], o: { acts?: WrapAct[]; heals?: boolean; minutes?: number; turnsEach?: number; back?: boolean } = {}) {
  const left = [stops].flat(), rows: WrapRow[] = [], asks: string[] = [];
  let undone = 0, clock = 1, turns = 0;
  const r = await runBodyWrap({
    acts: o.acts ?? ALL, record: row => rows.push(row), undo: async () => { undone++; return o.back !== false; }, now: () => clock, turns: () => turns,
    step: async name => left.find(s => s.step === name)?.words ?? null,
    repair: async (refusal, ask) => {
      asks.push(ask); clock += (o.minutes ?? 1) * 60_000; turns += o.turnsEach ?? 1;
      const i = left.findIndex(s => s.step === refusal.step);
      if (o.heals !== false && left[i]!.cure === refusal.act && (refusal.act !== 'body' || /^\(fail\)|error TS\d+/mu.test(ask))) left.splice(i, 1);
      return null;
    },
  });
  return { ...r, rows, asks, undone, repaired: rows.filter(x => x.step === 'repair').map(x => `${x.code}:${x.why}`) };
}
const passed = async (stops: readonly Stop[], acts?: WrapAct[]) => (await Promise.all(stops.map(async s => (await walk(s, { acts })).ok ? [s.id] : []))).flat();
const scene = (id: string, title: string, body: (root: string) => Promise<Record<string, unknown> | void>): SimWorldScenario => ({ id, title, async run(ctx) {
  try { ctx.recorder.event('body-wrap', (await body(ctx.universeRoot)) ?? {}); return { ok: true as const }; }
  catch (error) { return { ok: false as const, reason: 'the walk differs', diff: String(error).slice(0, 1500) }; }
} });

export const simWorldScenarios: SimWorldScenario[] = [
  scene('BODY-WRAP-NINE-STOPS', 'The nine stops of 12-22: how many the graph can carry on without ARG, with it, and when the refusal names its error', async () => {
    const off = await passed(NINE, []), on = await passed(NINE), named = await passed(NINE.map(s => s.words === UNNAMED ? { ...s, words: NAMED } : s));
    assert.deepEqual([off, on, named], [[], ['17018', '17036', '16974'], ['17018', '17012', '17013', '17023', '17025', '17036', '16974']]);
    return { off: off.length, on: on.length, named: named.length, of: NINE.length };
  }),
  scene('BODY-WRAP-CLEAN', 'A body nothing stops walks every step once and repairs nothing', async () => {
    const r = await walk([]);
    assert.deepEqual([r.ok, r.rows.map(x => x.step), r.repairs], [true, [...WRAP_STEPS], 0], r.why);
  }),
  scene('BODY-WRAP-NEVER', 'A refused security file is not repaired even though a body could; an unknown stop goes up with its words', async () => {
    const security = await walk(NINE.find(s => s.id === '17014')!), unknown = await walk(NINE.find(s => s.id === '16989')!);
    assert.deepEqual([security.ok, security.repairs, security.refusal?.code], [false, 0, 'security']);
    assert.deepEqual([unknown.ok, unknown.repairs, unknown.refusal?.words], [false, 0, 'implement-abort=no-diff']);
  }),
  scene('BODY-WRAP-NO-EFFECT', 'A repair that removes no error is undone, the next one is told, and the third is not made', async () => {
    const r = await walk({ id: 'x', step: 'push', words: 'a.ts(1,1): error TS2322: bad', cure: 'body' }, { heals: false });
    assert.deepEqual([r.ok, r.repaired, r.undone], [false, ['type-error:body', 'type-error:body'], 2], r.why);
    assert.match(r.asks[1]!, /Tried before: type-error: body, no error gone, undone/u);
    assert.equal(r.run.path.at(-1), 'up');
    assert.match((await walk({ id: 'x', step: 'push', words: 'a.ts(1,1): error TS2322: bad', cure: 'body' }, { heals: false, back: false })).asks[1]!, /no error gone, and its changes are still in the folder/u);
    const slow = await walk({ id: 'x', step: 'push', words: 'a.ts(1,1): error TS2322: bad' }, { minutes: 31 }), long = await walk({ id: 'x', step: 'push', words: 'a.ts(1,1): error TS2322: bad' }, { turnsEach: 4 });
    assert.deepEqual([r.limit, slow.limit, long.limit, (await walk(NINE[7]!)).limit], ['same', 'minutes', 'turns', undefined]);
    assert.deepEqual([slow.repairs, slow.why.split(' · ')[0], long.repairs, long.why.split(' · ')[0]], [1, 'limit reached: 30 minutes', 1, 'limit reached: 4 body turns']);
  }),
  scene('BODY-WRAP-ONE-GOAL', 'HQ turns the walk on for one named goal: that goal walks, also next to another goal in one batch, and the other one does not', async root => {
    const told = (...goals: string[]) => goals.filter(g => bodyWrapLive(g, wrapLaunchEnv(goals, root))).join(), set = async (key: string, value: string) => {
      const r = await setOpsValue({ key: `body-wrap.yaml#${key}`, value, by: 'OP', why: 'sim', untilMs: Date.now() + 60_000 }, { stateRoot: root }); assert.ok(r.ok, r.error);
    };
    const seen = [told('A')];
    await set('live', '1'); seen.push(told('A'));
    await set('only_goal', 'A'); seen.push(told('A'), told('B'), told('A', 'B'));
    await set('only_goal', 'all'); seen.push(told('B'));
    await set('live', '0'); seen.push(told('A'));
    assert.deepEqual(seen, ['', '', 'A', '', 'A', 'B', '']);
    assert.equal(bodyWrapLive('', { ELANOUS_CAPSULE_BODY_WRAP: '' }), false);
  }),
  scene('BODY-WRAP-FOLDER-BACK', 'An undone repair leaves the files as they were, unfinished ones too, and keeps what it wrote under a ref', async root => {
    const dir = join(root, 'folder'), put = (f: string, text: string) => writeFileSync(join(dir, f), text), read = (f: string) => existsSync(join(dir, f)) ? readFileSync(join(dir, f), 'utf8') : null;
    const git = (args: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
    mkdirSync(dir, { recursive: true }); git(['init', '-q', '-b', 'work']); put('a', 'base'); put('.gitignore', 'dep\n'); git(['add', '.']); git(['commit', '-qm', 'base']);
    put('a', 'mine, not committed'); put('new', 'mine, not tracked'); put('dep', 'installed');
    const status = git(['status', '--porcelain']), mark = markFolder(git);
    assert.equal(git(['status', '--porcelain']), status);
    // Only edits and a new file, no commit: the head alone would say nothing happened.
    put('a', 'repair'); put('extra', 'repair'); rmSync(join(dir, 'new'));
    assert.ok(restoreFolder(git, mark, 'refs/body-wrap/x/1'));
    assert.deepEqual([read('a'), read('new'), read('extra'), read('dep'), git(['status', '--porcelain'])], ['mine, not committed', 'mine, not tracked', null, 'installed', status]);
    assert.equal(git(['show', 'refs/body-wrap/x/1:extra']), 'repair');
    put('a', 'repair 2'); git(['commit', '-qam', 'repair 2']); put('extra', 'repair 2');
    assert.ok(restoreFolder(git, mark, 'refs/body-wrap/x/2'));
    assert.deepEqual([read('a'), read('extra'), git(['rev-parse', 'HEAD']).trim(), git(['status', '--porcelain'])], ['mine, not committed', null, mark.head, status]);
    assert.ok(restoreFolder(git, mark, 'refs/body-wrap/x/3'));
    assert.throws(() => git(['rev-parse', '--verify', '-q', 'refs/body-wrap/x/3']));
  }),
  scene('BODY-WRAP-TWO-STOPS', 'A folder repair before the work and a type repair after it both fit in one goal, each at its own step', async () => {
    const r = await walk([{ id: 'a', step: 'prepare', words: 'error: could not lock config file .git/config: File exists', cure: 'prepare' }, { id: 'b', step: 'push', words: 'a.ts(1,1): error TS2322: bad', cure: 'body' }]);
    assert.deepEqual([r.ok, r.repaired, r.rows.filter(x => x.step === 'work').length], [true, ['folder:prepare', 'type-error:body'], 1], r.why);
  }),
];
