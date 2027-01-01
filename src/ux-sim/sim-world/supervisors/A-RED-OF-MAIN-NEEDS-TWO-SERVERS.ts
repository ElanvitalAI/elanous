// RED-NEEDS-TWO-SERVERS — the real build check of main over invented servers. What is invented: the servers' answers, the commits and the clock.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildAskedPath, buildOnPool, checkMainWebBuild, webBuildPath, webScreenBroken, type MainBuild, type WebBuildIo, type WebBuildRow } from '../../../land-graph/train/main-web-build.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import type { SimWorldScenario } from '../types.js';

const ID = 'A-RED-OF-MAIN-NEEDS-TWO-SERVERS';
const [GOOD, ASKED, NEXT, LAST] = ['a', 'b', 'c', 'd'].map(c => c.repeat(40)) as [string, string, string, string];
const ORDER = [GOOD, ASKED, NEXT, LAST], older = (a: string, b: string) => ORDER.indexOf(a) >= 0 && ORDER.indexOf(a) <= ORDER.indexOf(b);
const GREEN = 'WEB_BUILD rc=0\n';
// The last lines of 1 January 12:32, shortened.
const SLOW = '390 |         const reason = `attempt ${attempt} timed out after ${LIMIT}ms`;\nerror: PWA screen build attempt 2 timed out after 300000ms; keeping the previously installed screens\nerror: spawnSync bun ETIMEDOUT\nSERVER load average: 61.20\nWEB_BUILD rc=1\n';
// True faults of the source whose output carries the words of a tired server: in a quoted line, and as the error itself.
const BROKEN = '390 |         const reason = `attempt ${attempt} timed out after ${LIMIT}ms`;\n      path: ETIMEDOUT is only a word here\nerror: Module not found: Can\'t resolve \'node:fs\'\nWEB_BUILD rc=1\n';
const WORDS = 'PWA screen build attempt 1 timed out after 300000ms; retrying once\nerror: connect ETIMEDOUT 10.0.0.1:443\nerror: the page test timed out after 5000ms\nENOSPC ENOMEM No space left on device\nJavaScript heap out of memory\nWEB_BUILD rc=1\n';

export async function redScene(root: string) {
  mkdirSync(join(root, 'land-rail'), { recursive: true });
  let now = Date.parse('2027-01-01T03:22:00Z'), answers: Record<string, string> = {};
  const asked: string[] = [];
  const io: WebBuildIo = { clock: () => new Date(now), changed: () => ['apps/pwa/src/page.tsx', 'apps/desktop/src/main.ts'],
    build: (_, ask) => buildOnPool(['one', 'two', 'three', 'four'], async host => { asked.push(host); return { out: answers[host] ?? '' }; }, ask) };
  const check = async (head: string, said: Record<string, string>, what: MainBuild = 'web') => { answers = said; asked.length = 0; now += 11 * 60_000; return [await checkMainWebBuild(root, head, io, what), asked.join(' ')]; };
  const row = (what: MainBuild = 'web') => JSON.parse(readFileSync(webBuildPath(root, what), 'utf8')) as WebBuildRow;
  const note = () => JSON.parse(readFileSync(buildAskedPath(root, 'web'), 'utf8')) as { commit: string; state: string; reds: { host: string; seconds: number; log: string; unmeasured?: true }[] };
  const open = () => failures(root).filter(f => f.ref === 'main-web-build' && f.status !== 'closed' && !f.pendingProof);
  const broken = (sha: string, what: MainBuild = 'web') => webScreenBroken(root, sha, older, what);
  assert.deepEqual(await check(GOOD, { one: GREEN }), ['green', 'one']);

  // 1 January: the first server runs out of time, the next one builds the same commit. Nothing is broken, and the slow server stays on record.
  assert.deepEqual(await check(ASKED, { one: SLOW, two: GREEN }), ['green', 'one two']);
  assert.deepEqual([row().ok, row().broken, broken(ASKED), note().state, note().reds.map(r => [r.host, r.unmeasured])], [true, undefined, false, 'builds elsewhere', [['one', true]]]);
  assert.ok(/timed out after 300000ms/u.test(note().reds[0]!.log) && /load average/u.test(note().reds[0]!.log) && typeof note().reds[0]!.seconds === 'number');

  // Three servers out of time: no verdict, main keeps its last one, and nobody is told of a broken main.
  assert.deepEqual(await check(NEXT, { one: SLOW, two: SLOW, three: SLOW, four: GREEN }), ['unmeasured', 'one two three']);
  assert.deepEqual([row().commit, row().ok, broken(NEXT)], [ASKED, true, false]);
  // One true red, and no other server answers: a question, still not broken. The same server again confirms nothing.
  assert.deepEqual(await check(NEXT, { one: BROKEN }), ['unmeasured', 'one two three four']);
  assert.deepEqual([note().state, note().reds.at(-1)!.unmeasured, broken(NEXT)], ['asked again', undefined, false]);
  assert.deepEqual(await check(NEXT, { one: BROKEN }), ['unmeasured', 'two three four one']);
  // The next round remembers the first red: one other server is enough. Its words (ETIMEDOUT, no space) do not make it a tired server. Two say the same of the same commit: that is a red, with both names.
  assert.deepEqual(await check(NEXT, { two: WORDS }), ['red', 'two']);
  assert.deepEqual([row().ok, new Set(row().reds!.filter(r => !r.unmeasured).map(r => r.host)).size, broken(NEXT), broken(LAST), broken(ASKED)], [false, 2, true, true, false]);
  const told = open();
  assert.equal(told.length, 1); assert.match(told[0]!.evidence!, /one, two say red\./u);

  // Both were wrong: the same commit is asked once more after an hour, builds, and the range that it opened is gone.
  assert.deepEqual(await check(NEXT, { one: GREEN }), ['skipped', '']);
  now += 60 * 60_000;
  assert.deepEqual(await check(NEXT, { three: GREEN }), ['green', 'three']);   // the two that said red are asked last
  assert.deepEqual([row().broken, broken(NEXT), open().length], [undefined, false, 0]);

  // The desktop program goes the same way, and a repair in a later commit leaves the broken commits broken.
  const desktop = (out: string) => out.replaceAll('WEB_BUILD', 'DESKTOP_BUILD');
  assert.deepEqual(await check(GOOD, { one: desktop(GREEN) }, 'desktop'), ['green', 'one']);
  assert.deepEqual(await check(ASKED, { one: desktop(BROKEN), two: 'DESKTOP_BUILD rc=124\n', three: desktop(BROKEN) }, 'desktop'), ['red', 'one two three']);
  assert.deepEqual(await check(LAST, { one: desktop(GREEN) }, 'desktop'), ['green', 'one']);
  assert.deepEqual([broken(ASKED, 'desktop'), broken(NEXT, 'desktop'), broken(LAST, 'desktop')], [true, true, false]);
  assert.ok(existsSync(buildAskedPath(root, 'desktop')));
  writeFileSync(join(root, 'land-rail', 'scene-done'), '');
  return { web: row(), desktop: row('desktop') };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: ID, title: 'Main is called broken only when two servers say the same of the same commit',
  async run(ctx) { ctx.recorder.event('main-builds', await redScene(ctx.universeRoot)); return { ok: true }; },
}];
