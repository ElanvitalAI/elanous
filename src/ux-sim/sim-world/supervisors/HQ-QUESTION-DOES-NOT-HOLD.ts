// 12-30 16:02:57 a chat waited 23.8 s, and with it every phone, page and terminal: before each request to the codex subscription the server asked the arbiter over ssh
// «am I still headquarters?» and stood still until ssh ended. The real question, rule, local files, child processes and a real page and pipe in the same process.
// Stand-ins: a program named ssh that is slow, answers or fails, the clock (seconds of the lease), and shorter limits.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createFenceAnswer } from '../../../hq/fence-answer.js';
import { hqFenceDecision } from '../../../hq/hq.js';
import type { SimWorldScenario } from '../types.js';

const START = 4_000_000_000; // the made-up clock, in seconds
const sleep = (ms: number) => new Promise(done => setTimeout(done, ms));
async function world(root: string, run: (w: ReturnType<typeof open>) => Promise<void>) {
  const path = process.env.PATH, w = open(root); process.env.PATH = `${w.bin}:${path}`;
  try { await run(w); return { ok: true as const }; }
  catch (e) { return { ok: false as const, reason: 'the question about headquarters held the server or gave a wrong answer', diff: e instanceof Error ? e.message : String(e) }; }
  finally { process.env.PATH = path; }
}
function open(root: string) {
  const bin = join(root, 'bin'), clock = { t: START }, say = join(root, 'say'), localPath = join(root, 'state', 'hq', 'local.json');
  mkdirSync(bin, { recursive: true }); mkdirSync(join(root, 'state', 'hq'), { recursive: true });
  // The host is the argument before the script. It writes down that it was asked, then does what `say/<host>` tells it.
  mkdirSync(say); writeFileSync(join(bin, 'ssh'), `#!/bin/bash\nh="\${@: -2:1}"; echo "$h" >> "${root}/asked"; . "${say}/$h"\n`, { mode: 0o755 });
  const host = (name: string, script: string) => writeFileSync(join(say, name), script);
  const lease = (holder: string, generation: number, renewedAt = START, ttlSeconds = 1500) => host('arbiter-1', `echo ${START}; echo ----; echo '${JSON.stringify({ holder, generation, acquiredAt: START, renewedAt, ttlSeconds, views: {}, dualUnreachableStreak: 0 })}'`);
  const local = (state: object) => writeFileSync(localPath, JSON.stringify(state));
  const answer = createFenceAnswer({ policy: { fresh_sec: 60, renew_sec: 40, limit_sec: 1.5, standby_after_sec: 0.3 },
    hq: { config: { arbiter: 'arbiter-1', standby: 'standby-1', hostName: 'hq-1' }, hostPath: join(root, 'no-host-file'), localPath, now: () => clock.t } });
  return { root, bin, clock, host, lease, local, answer, localPath, asked: () => existsSync(join(root, 'asked')) ? readFileSync(join(root, 'asked'), 'utf8').trim().split('\n') : [] };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'SLOW-ARBITER-HOLDS-NOBODY', title: 'While the arbiter is silent for 20 seconds, pages and terminal keys go on', run: ({ universeRoot, recorder }) => world(join(universeRoot, 'slow'), async w => {
    w.host('arbiter-1', 'exec sleep 20'); w.host('standby-1', 'exec sleep 20'); w.local({ holder: 'hq-1', generation: 7, confirmedAt: START - 100, ttlSeconds: 1500 });
    const page = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('page') }), terminal = spawn('cat', { stdio: ['pipe', 'pipe', 'ignore'] });
    let typed = ''; terminal.stdout.setEncoding('utf8').on('data', (d: string) => { typed += d; });
    const kept = w.answer.keep();
    try {
      const chat = w.answer.decide('ledger-cli'), began = performance.now(); let slowest = 0, keys = 0, done = false; void chat.then(() => { done = true; });
      while (!done) {
        const t = performance.now(); assert.equal(await (await fetch(page.url)).text(), 'page');
        terminal.stdin.write('k'); keys++; while (typed.length < keys) { await sleep(1); assert.ok(performance.now() - t < 2000, 'a key did not come back'); }
        const at = performance.now(), early = hqFenceDecision('ledger-cli'); assert.deepEqual([early.run, early.reason], [false, 'no-answer'], 'a caller that cannot wait is refused at once, not held');
        assert.ok(performance.now() - at < 200, 'a synchronous caller in the server started ssh'); slowest = Math.max(slowest, performance.now() - t); await sleep(20);
      }
      const waited = performance.now() - began, decided = await chat;
      assert.ok(keys > 10 && slowest < 200, `page and key took up to ${Math.round(slowest)} ms`);
      assert.ok(waited > 1000 && waited < 3000, `one limit for the whole question, not one for each host: ${Math.round(waited)} ms`);
      assert.deepEqual([decided.run, decided.reason], [true, 'within-ttl'], 'the confirmation of this host is young enough, as before'); assert.equal(hqFenceDecision('ledger-cli').reason, 'within-ttl');
      assert.deepEqual(w.asked(), ['arbiter-1', 'standby-1'], 'one question for the server and the chat'); assert.equal((JSON.parse(readFileSync(w.localPath, 'utf8')) as { confirmedAt: number }).confirmedAt, START - 100, 'silence confirms nothing');
      recorder.event('hq.question.slow', { under200ms: true });
    } finally { kept.stop(); terminal.kill(); await page.stop(true); }
  }) },
  { id: 'ANOTHER-HEADQUARTERS-IS-HEARD-AT-ONCE', title: 'One question for many requests; another holder refuses every later use', run: ({ universeRoot, recorder }) => world(join(universeRoot, 'other'), async w => {
    w.lease('hq-1', 7); w.host('standby-1', 'exit 255');
    const many = await Promise.all(Array.from({ length: 10 }, () => w.answer.decide('ledger-cli'))); assert.ok(many.every(d => d.run && d.reason === 'holder')); assert.equal(w.asked().length, 1, 'ten requests, one question');
    w.lease('hq-2', 8); w.clock.t = START + 59; assert.equal((await w.answer.decide('ledger-cli')).run, true); assert.equal(w.asked().length, 1);
    w.clock.t = START + 60; const other = await w.answer.decide('ledger-cli'); assert.deepEqual([other.run, other.reason, other.holder, w.asked().length], [false, 'not-holder', 'hq-2', 2], 'an answer is used for 60 seconds, not longer');
    w.host('arbiter-1', 'exit 255'); for (let i = 0; i < 5; i++) assert.equal((await w.answer.decide('ledger-cli')).run, false, 'refused');
    w.clock.t += 60; assert.equal((await w.answer.decide('ledger-cli')).reason, 'stale-generation', 'a silent arbiter does not give the login back');
    recorder.event('hq.question.other', { asked: w.asked().length });
  }) },
  { id: 'NO-ANSWER-IN-TIME-IS-NO', title: 'Unread past the valid time, past the end of the lease or under a write freeze: no use', run: ({ universeRoot, recorder }) => world(join(universeRoot, 'unread'), async w => {
    w.host('arbiter-1', 'exit 255'); w.host('standby-1', 'exit 255'); w.local({ holder: 'hq-1', generation: 7, confirmedAt: START - 1490, ttlSeconds: 1500 });
    assert.equal((await w.answer.decide('ledger-cli')).reason, 'within-ttl'); w.clock.t = START + 11; const past = await w.answer.decide('ledger-cli');
    assert.deepEqual([past.run, past.reason, w.asked().length], [false, 'no-quorum-expired', 2], 'the valid time ends inside the 60 seconds of the reading, and no new question is needed to see it');
    w.clock.t = START + 100; w.lease('hq-1', 7, START - 1380); assert.equal((await w.answer.decide('ledger-cli')).run, true); const asked = w.asked().length;
    w.clock.t = START + 121; w.host('arbiter-1', 'exit 255'); w.answer.now('ledger-cli'); assert.equal(w.answer.now('ledger-cli').reason, 'no-answer', 'the lease that was read has ended'); await w.answer.decide('ledger-cli'); assert.ok(w.asked().length > asked, 'so it is asked again');
    w.lease('hq-1', 7, START + 200); w.clock.t = START + 200; assert.equal((await w.answer.decide('ledger-cli')).run, true); writeFileSync(join(w.root, 'state', 'hq', 'WRITE-FREEZE'), '');
    assert.equal((await w.answer.decide('ledger-cli')).reason, 'write-freeze', 'a freeze counts at once, whatever was read');
    recorder.event('hq.question.unread', { asked: w.asked().length });
  }) },
];
