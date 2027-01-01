import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync } from 'node:fs';
import { createLiveEyes, type LiveEyesPolicy, type WatchEvents } from '../../../live-eyes/session.js';
import shippedPolicy from '../../../../graphs/policies/live-eyes.yaml';
import { join } from 'node:path';
import type { SpawnSyncReturns } from 'node:child_process';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LIVE-EYES-OPERATOR-VIEW', title: 'Operator sees live talk costs and endings',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'state');
    mkdirSync(join(root, 'live-eyes'), { recursive: true });
    const call = (json = true) => spawnElanousSync(['--config-dir', root, 'live-eyes', ...(json ? ['--json'] : [])], { stateDir: root, encoding: 'utf8' }) as SpawnSyncReturns<string>;
    const empty = call(false);
    assert.equal(empty.status, 0, `E1 expected exit 0, observed ${empty.status}: ${empty.stderr}`);
    assert.match(empty.stdout, /No live talks today\./, `E1 expected empty message, observed ${empty.stdout}`);
    const date = new Date(); date.setHours(12, 0, 0, 0);
    let now = date.getTime();
    const policy = { ...shippedPolicy, usd_per_minute: { voice: 0.06, seeing: 0, standby: 0 }, day_limit_usd: 100, page_gone_s: 30, quiet_end_s: 300, watch_must_open_s: 300, note_every_s: 1 } as LiveEyesPolicy; // source: 내부 문서 `SIMKIT` §4 — deterministic service fixture
    let tick = () => {};
    let events: WatchEvents | undefined;
    const service = (limit: number) => createLiveEyes({ root, policy: { ...policy, day_limit_usd: limit }, now: () => now,
      keyOf: async () => 'fake-key', post: async () => Response.json({ session: { id: 'fake-session' }, transport: { sdp: 'fake-answer' } }),
      attach: (_url, _key, handlers) => { events = handlers; return { send() {}, close() {} }; },
      everySecond: run => { tick = run; return () => {}; },
    });
    const start = async (limit: number) => {
      const eyes = service(limit); const answer = await eyes.start('fake-offer', false);
      assert.equal(answer.ok, true, `expected talk to start, observed ${JSON.stringify(answer)}`);
      if (!answer.ok) throw new Error('start refused');
      events?.open();
      return { eyes, id: answer.id };
    };
    const person = await start(100);
    events?.event({ type: 'session.input_transcript.delta', text: 'PRIVATE-WORDS' });
    now += 10_000; person.eyes.stop(person.id);
    const limit = await start(0.08); now += 70_000; tick();
    const page = await start(100); now += 30_000; tick();
    const closed = JSON.parse(call().stdout.trim().split('\n').at(-1)!);
    assert.equal(closed.totals.seconds, 110, `C1 expected 110 seconds, observed ${closed.totals.seconds}`);
    assert.ok(Math.abs(closed.totals.usd - 0.11) < 0.0000001, `C1 expected $0.11, observed ${closed.totals.usd}`); // source: 내부 문서 `SIMKIT` §1 — floating-point fixture tolerance
    const unfinished = await start(100); now += 5_000; tick();
    appendFileSync(join(root, 'live-eyes', 'talks.jsonl'), '{broken\n');
    const result = call();
    assert.equal(result.status, 0, `expected CLI success, observed ${result.status}: ${result.stderr}`);
    const report = JSON.parse(result.stdout.trim().split('\n').at(-1)!);
    assert.equal(report.talks.length, 4, `E2 expected four talks despite broken row, observed ${result.stdout}`);
    assert.equal(report.talks[0].id, limit.id, `expected limit first, observed ${result.stdout}`);
    assert.deepEqual(report.talks[1], { id: person.id, seconds: 10, usd: 0.01, firstSoundMs: null, jobs: null, reason: 'person' }, `C1 expected person measurements, observed ${result.stdout}`);
    assert.equal(report.talks[2].id, page.id, `C1 expected page talk, observed ${result.stdout}`);
    assert.equal(report.talks[2].reason, 'page-gone', `C1 expected page-gone, observed ${result.stdout}`);
    assert.equal(report.damaged, true, `E2 expected damage reported, observed ${result.stdout}`);
    assert.equal(report.totals.seconds, null, `E2 expected unknown total with a broken row, observed ${result.stdout}`);
    assert.equal(report.totals.usd, null, `C2 expected unknown incomplete total, observed ${result.stdout}`);
    assert.equal(report.talks[3].id, unfinished.id, `C2 expected unfinished talk, observed ${result.stdout}`);
    assert.equal(report.talks[3].reason, 'open-or-lost', `C2 expected open-or-lost, observed ${result.stdout}`);
    assert.equal(report.talks[3].usd, null, `C2 expected unknown cost, observed ${result.stdout}`);
    assert.ok(!result.stdout.includes('PRIVATE-WORDS'), 'expected spoken content excluded');
    ctx.recorder.event('live-eyes.operator', { checked: true });
    return { ok: true };
  },
}];
