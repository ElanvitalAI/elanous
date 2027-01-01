import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { failures } from '../failure-inbox/index.js';
import { brokenMainFixed, reportBrokenMain } from '../../land-graph/train/broken-main.js';
import { judge, judgeMac, loadPolicy, macStartScript, MARK, nextOf, PARTS, startScript, visit, type Policy, type Ports, type State, type Want } from './index.js';

const policy: Policy = await loadPolicy();
const out = (tree: string, rc = 0, dropped = 0, sentences = 2, log = '') => `tree ${tree}\nrc ${rc}\ndropped ${dropped}\nsentences ${sentences}\n${log}`;
const broken = '/Users/x/ios-build-check/src/apps/ios/ElanousiOS/ShareExtension/SharePlaces.swift:283:22: error: cannot find type \'ElanousBotEntity\' in scope';

test('an error in our code is red, a drop of the sentences too, and a build that broke for another reason is not measured', () => {
  expect(judge(out('t')).verdict).toBe('green');
  expect(judge(out('t', 65, 0, 2, broken))).toEqual({ verdict: 'red', why: "apps/ios/ElanousiOS/ShareExtension/SharePlaces.swift:283:22: error: cannot find type 'ElanousBotEntity' in scope" });
  expect([judge(out('t', 0, 1, 0)).verdict, judge(out('t', 0, 0, 0)).verdict]).toEqual(['red', 'red']);
  expect([judge(out('t', 65, 0, 0, 'error: No space left on device')).verdict, judge(out('t', 142)).verdict, judge('tree t\n').verdict]).toEqual(['unmeasured', 'unmeasured', 'unmeasured']);
});

/** A Mac that builds what `answers` says, and a pull request page. */
function world(wants: Want[], answers: Record<string, string | null>) {
  const state: State = { answers: {}, said: {} }, log: string[] = [];
  const w = { wants, now: 0, start: 'started', state, log, round: (used = policy) => visit(state, used, ports) };
  const ports: Ports = {
    now: () => w.now, wants: () => w.wants, start: () => w.start, collect: ({ tree }) => answers[tree] ?? null,
    comment: (pr, text) => { log.push(`comment ${pr} ${text.includes(MARK)}`); return true; }, hold: (pr, head) => { log.push(`hold ${pr} ${head}`); },
    unhold: pr => { log.push(`unhold ${pr}`); }, tell: () => { log.push('tell main'); return true; },
    repair: async (head, why) => { log.push(`repair ${head} ${why.split(':')[0]}`); }, repaired: async head => { log.push(`repaired ${head}`); },
  };
  return w;
}
const main: Want = { pr: 0, head: 'm1', tree: 'main' }, bad: Want = { pr: 7, head: 'h7', tree: 'bad' }, good: Want = { pr: 8, head: 'h8', tree: 'good' };

test('one build at a time; the pull request that breaks the app is told once and waits alone, its next head is read', async () => {
  const answers: Record<string, string> = { main: out('main'), bad: out('bad', 65, 0, 2, broken), good: out('good'), mended: out('mended') };
  const w = world([main, bad, good], answers);
  expect(await w.round()).toBe('main started');
  expect(await w.round()).toBe('main green · #8 started');
  expect(await w.round()).toBe('#8 green · #7 started');
  await w.round(); await w.round();
  expect(w.log.filter(line => !line.startsWith('unhold 8'))).toEqual(['comment 7 true', 'hold 7 h7']);
  w.wants = [main, { ...bad, head: 'h7b', tree: 'mended' }, good]; w.log.length = 0;
  await w.round(); await w.round();
  expect(w.log).toContain('unhold 7'); expect(w.log.some(line => line.startsWith('hold'))).toBe(false);
});

test('while main itself does not build it is said once, and no pull request is held for it', async () => {
  const w = world([main, bad], { main: out('main', 65, 0, 2, broken), bad: out('bad', 65, 0, 2, broken), mended: out('mended') });
  for (let i = 0; i < 5; i++) await w.round();
  const asked = 'repair m1 apps/ios/ElanousiOS/ShareExtension/SharePlaces.swift';
  expect(w.log).toEqual([asked, 'tell main']);
  w.now += policy.main_again_min * 60_000; await w.round(); // the goal may have ended without a repair
  expect(w.log).toEqual([asked, 'tell main', asked]);
  w.wants = [{ pr: 0, head: 'm2', tree: 'mended' }]; w.log.length = 0;
  for (let i = 0; i < 4; i++) await w.round();
  expect(w.log).toEqual(['repaired m2']);
});

test('a Mac that is away, full or silent holds nothing, and the same content is tried only a few times', async () => {
  const w = world([main, bad], {});
  w.start = 'a-mac was not reached';
  expect(await w.round()).toBe('main not measured: a-mac was not reached');
  w.start = 'started'; await w.round();
  w.now += (policy.max_run_min + 6) * 60_000; expect(await w.round()).toBe('main unmeasured · #7 started');
  while (nextOf(w.wants, w.state, policy, Infinity)) { w.now += (policy.max_run_min + policy.retry_min) * 60_000; await w.round(); }
  expect(w.state.answers.main?.tries).toBe(policy.tries);
  expect(nextOf([main], w.state, policy, Infinity)).toBeNull();
  expect(w.log).toEqual([]);
  expect(await w.round({ ...policy, host: '' })).toBe('off: no host');
});

test('the door for a broken main makes one goal, and closes it when main builds', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ios-build-'));
  try {
    const report = (now: number) => reportBrokenMain(root, { what: 'ios-build', line: 'Main cannot build the iPhone app', head: 'a'.repeat(40), evidence: broken, done: 'it builds' }, now);
    const now = Date.now(), first = await report(now), second = await report(now + 1000);
    expect([first.goalId, second.id, failures(root).length]).toEqual([`MAIN-BROKEN-IOS-BUILD-${'A'.repeat(12)}`, first.id, 1]);
    await brokenMainFixed(root, 'ios-build', `iPhone app builds at ${'b'.repeat(40)}`, now + 2000);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the host is one operating value, and the guardian runs the check', async () => {
  const read = async (path: string) => Bun.YAML.parse(await Bun.file(resolve(import.meta.dir, '../../..', path)).text()) as any;
  expect((await read('graphs/policies/ops-values/ios-build-check.yaml')).keys['ios-build-check.yaml#host'].type).toBe('string');
  expect((await loadPolicy()).folder).toBe('ios-build-check');
  expect((await read('graphs/triggers/ios-build-check.yaml')).nodes[0].with.command).toContain('src/kit/ios-build/index.ts --state-dir {stateRoot}/loops/ios-build-check');
  expect((await read('graphs/loop-agents/guardian/agent.yaml')).supervises.some((row: { graph: string }) => row.graph === 'ios-build-check')).toBe(true);
  expect(Bun.spawnSync(['bash', '-n'], { stdin: Buffer.from(startScript(policy, 'abc')) }).exitCode).toBe(0);
});

// ── the native parts of the Mac app (--part mac-helper) ──
const helper = "/Users/x/mac-helper-check/src/apps/desktop/native/mac-hand/Sources/ElanousHand/Capture.swift:206:18: \u001b[1;31merror: \u001b[1;39m'init(display:includingWindows:)' has been renamed to 'init(display:including:)'\u001b[0;0m";

test('the helper of the Mac app: the break of 12-31 is red with its file and line, a broken tool is not measured', () => {
  expect(judgeMac('tree t\nrc 0\n')).toEqual({ verdict: 'green', why: '' });
  expect(judgeMac(`tree t\nrc 1\n${helper}\nerror: Build failed`)).toEqual({ verdict: 'red',
    why: "apps/desktop/native/mac-hand/Sources/ElanousHand/Capture.swift:206:18: error: 'init(display:includingWindows:)' has been renamed to 'init(display:including:)'" });
  expect(judgeMac('tree t\nrc 1\nmac-touch.node names private parts of macOS: _touchX').verdict).toBe('red');
  expect([judgeMac('tree t\nrc 1\nerror: unable to resolve package yaml').verdict, judgeMac('tree t\n').verdict]).toEqual(['unmeasured', 'unmeasured']);
});

test('main is compiled again after a day without a change, and a red main asks for its own repair', async () => {
  const part = PARTS['mac-helper'], own = await loadPolicy(undefined, part.policy), state: State = { answers: {}, said: {} }, log: string[] = [];
  let now = 0, said = 'tree main\nrc 0\n';
  const ports: Ports = { now: () => now, wants: () => [main], start: () => 'started', collect: () => said, comment: () => true, hold: () => {}, unhold: () => {},
    tell: text => { log.push(text.split('\n')[0]!); return true; }, repair: async (head, why) => { log.push(`repair ${head} ${why.split(':')[0]}`); }, repaired: async () => {} };
  expect(await visit(state, own, ports, part)).toBe('main started');
  expect(await visit(state, own, ports, part)).toBe('main green · nothing to build');
  now += own.main_fresh_hours! * 3_600_000; said = `tree main\nrc 1\n${helper}`;
  expect(await visit(state, own, ports, part)).toBe('main started');
  expect(await visit(state, own, ports, part)).toBe('main red · nothing to build');
  expect(log).toEqual(['repair m1 apps/desktop/native/mac-hand/Sources/ElanousHand/Capture.swift', '[mac-helper-build] main does not build the screen-control helper of the Mac app (m1). Its repair goal is made; no landing waits for it.']);
});

test('the helper check has a Mac, a trigger, a keeper, and a repair record of its own', async () => {
  const read = async (path: string) => Bun.YAML.parse(await Bun.file(resolve(import.meta.dir, '../../..', path)).text()) as any;
  const part = PARTS['mac-helper'], own = await loadPolicy(undefined, part.policy);
  expect((await read('graphs/policies/ops-values/mac-helper-check.yaml')).keys['mac-helper-check.yaml#host'].type).toBe('string');
  expect([own.host, own.folder]).toEqual([(await loadPolicy()).host, 'mac-helper-check']); // the Mac of the iPhone check, in a folder of its own
  expect((await read('graphs/triggers/mac-helper-check.yaml')).nodes[0].with.command).toContain('index.ts --part mac-helper --state-dir {stateRoot}/loops/mac-helper-check');
  expect((await read('graphs/loop-agents/guardian/agent.yaml')).supervises.some((row: { graph: string }) => row.graph === 'mac-helper-check')).toBe(true);
  for (const path of part.paths) expect(await Bun.$`test -e ${resolve(import.meta.dir, '../../..', path)}`.nothrow().then(run => run.exitCode)).toBe(0);
  expect(Bun.spawnSync(['bash', '-n'], { stdin: Buffer.from(macStartScript(own, 'abc')) }).exitCode).toBe(0);
  const root = mkdtempSync(join(tmpdir(), 'mac-helper-'));
  try {
    const now = Date.now(), first = await reportBrokenMain(root, { what: part.what, line: 'Main cannot build it', head: 'a'.repeat(40), evidence: helper, done: part.done }, now);
    expect(first.goalId).toBe(`MAIN-BROKEN-MAC-HELPER-BUILD-${'A'.repeat(12)}`);
    await brokenMainFixed(root, part.what, `builds at ${'b'.repeat(40)}`, now + 2000);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
