// RELAY-RESTART-WAIT — an install replaces the HQ relay under working bodies; a body with no other brain asks again and keeps its work.
import { beforeEach, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { _resetRelayClientForTest, makeHqRelayProvider } from './client';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installRelayAgent } from './install';
import { relayBuild, residentPolicy, writeCurrentGen, writePeerInfo } from './resident';

/** What the client waits when nothing is passed. */
const shippedWaitMs = 150_000;

beforeEach(_resetRelayClientForTest);
const refused = (code: string) => () => Response.json({ error: { code, status: 503, retryable: false } }, { status: 503 });
const gone = () => { throw new Error('connection refused'); };
const answer = () => new Response([{ admitted: { backend: 'agy', ref: 'agy:x', waitedMs: 0 } }, { event: { type: 'text', delta: 'answer' } }, { done: {} }].map(f => JSON.stringify(f)).join('\n'),
  { headers: { 'content-type': 'application/x-ndjson' } });

function body(replies: (() => Response)[], mayPay = false, endedKey = false) {
  let asked = 0, clock = 0; const paid: string[] = [];
  const other = { name: 'openrouter', defaultModel: 'm', available: () => true, async *chat() { paid.push('turn'); yield 'paid'; } };
  const p = makeHqRelayProvider('agy', { url: () => 'http://100.64.0.9:7841', token: () => 't', capsuleBase: () => 'c', log() {}, now: () => clock, sleep: async ms => { clock += ms; },
    fetch: (async () => replies[Math.min(asked++, replies.length - 1)]!()) as unknown as typeof fetch, fallback: async () => { if (endedKey) throw new Error('openrouter_api_key lease ended'); return { provider: other, model: 'm' }; }, mayPay: () => mayPay });
  const run = async () => { let out = ''; for await (const e of p.streamChat!([{ role: 'user', content: 'x' }], {})) if (e.type === 'text') out += e.delta; return out; };
  return { run, asked: () => asked, clock: () => clock, paid };
}

test('a draining relay, then none, then the new one: the same turn is answered and nothing is paid', async () => {
  const b = body([refused('draining'), refused('draining'), gone, answer]);
  expect(await b.run()).toBe('answer');
  expect(b.paid).toEqual([]);
  expect(b.clock()).toBeLessThan(shippedWaitMs);
});

test('a relay that stays away ends the turn after the wait; a refusal that no restart explains is not repeated', async () => {
  const away = body([gone]);
  await expect(away.run()).rejects.toThrow('unreachable');
  expect(away.clock()).toBeGreaterThanOrEqual(shippedWaitMs);
  // the next turn finds the relay back and does not wait out the time it is skipped
  expect(await body([answer]).run()).toBe('answer');
  const off = body([refused('disabled')]);
  await expect(off.run()).rejects.toThrow('disabled');
  expect([off.asked(), off.clock()]).toEqual([1, 0]);
});

test('a spare brain whose key has ended does not end the body while the relay is replaced', async () => {
  const b = body([gone, gone, answer], false, true);   // 12-23 15:11: cut mid-answer, then no relay for six seconds
  expect(await b.run()).toBe('answer');
  expect(b.clock()).toBeLessThan(shippedWaitMs);
  // a relay that stays away still names both reasons
  const away = body([gone], false, true);
  await expect(away.run()).rejects.toThrow(/unreachable.*the fallback brain cannot start: openrouter_api_key lease ended/);
  expect(away.clock()).toBeGreaterThanOrEqual(shippedWaitMs);
});

test('an answer that ran for minutes and is cut by the swap still gets the whole wait', async () => {
  // A swap cuts what outlived the drain. Counted from the turn's start, its wait was over before the new relay answered.
  let clock = 0, asked = 0;
  const p = makeHqRelayProvider('agy', { url: () => 'http://100.64.0.9:7841', token: () => 't', capsuleBase: () => 'c', log() {}, now: () => clock,
    sleep: async ms => { clock += ms; }, fallback: async () => null,
    fetch: (async () => {
      if (++asked === 1) { clock += 400_000; throw new Error('socket closed'); }
      return asked < 5 ? gone() : answer();
    }) as unknown as typeof fetch });
  let out = '';
  for await (const e of p.streamChat!([{ role: 'user', content: 'x' }], {})) if (e.type === 'text') out += e.delta;
  expect(out).toBe('answer');
});

test('a body asks for longer than a swap may take', () => {
  const p = residentPolicy();
  expect(p.drain).toBe(90_000);
  expect(shippedWaitMs).toBeGreaterThan(p.drain + p.bootstrapWait + p.verify);
});

test('a swap asks no other brain, even one the turn may pay for', async () => {
  const drained = body([refused('draining'), refused('draining'), gone, answer], true);
  expect(await drained.run()).toBe('answer');
  expect(drained.paid).toEqual([]);
  _resetRelayClientForTest();
  const cut = body([gone, gone, answer], true);   // an answer the swap cut: the first thing it sees is a closed connection
  expect(await cut.run()).toBe('answer');
  expect(cut.paid).toEqual([]);
});

test('a relay that stays away does let the other brain answer, after the whole wait', async () => {
  const b = body([gone], true);
  expect(await b.run()).toBe('paid');
  expect(b.clock()).toBeGreaterThanOrEqual(shippedWaitMs);
});

test('a body waits in vain once, not on every turn, and waits again after ten minutes or once the relay has answered', async () => {
  let clock = 0, up = false, paid = 0;
  const other = { name: 'openrouter', defaultModel: 'm', available: () => true, async *chat() { paid++; yield 'paid'; } };
  const p = makeHqRelayProvider('agy', { url: () => 'http://100.64.0.9:7841', token: () => 't', capsuleBase: () => 'c', log() {}, now: () => clock, mayPay: () => true,
    sleep: async ms => { clock += ms; }, fallback: async () => ({ provider: other as never, model: 'm' }), fetch: (async () => (up ? answer() : gone())) as unknown as typeof fetch });
  const turn = async () => { const from = clock; for await (const _ of p.streamChat!([{ role: 'user', content: 'x' }], {})) { /* drain */ } return clock - from; };
  expect(await turn()).toBe(shippedWaitMs);
  expect(await turn()).toBe(0);
  clock += 600_000;
  expect(await turn()).toBe(shippedWaitMs);
  clock += 61_000; up = true;            // past the minute in which an unreachable relay is not asked
  expect(await turn()).toBe(0);
  up = false;
  expect(await turn()).toBe(shippedWaitMs);
  expect(paid).toBe(4);
});

test('a used-up subscription is not a swap: it pays when paying is allowed and stops when it is not, at once in both cases', async () => {
  const may = body([refused('quota')], true);
  expect(await may.run()).toBe('paid');
  expect([may.paid.length, may.clock()]).toEqual([1, 0]);
  _resetRelayClientForTest();
  const no = body([refused('quota')]);
  await expect(no.run()).rejects.toThrow('quota');
  expect([no.paid.length, no.clock()]).toEqual([0, 0]);
});

test('a busy relay of an older build is kept for half a day, not swapped after each hourly install', () => { expect(residentPolicy().age).toBe(43_200_000); });

test('a 401 rekey that finds no token stops as not-configured without calling the relay again', async () => {
  let tokens: (string | undefined)[] = ['old-key', undefined];
  let asked = 0;
  const p = makeHqRelayProvider('agy', {
    url: () => 'http://100.64.0.9:7841',
    token: () => tokens.shift(),
    capsuleBase: () => 'c',
    log() {},
    sleep: async () => {},
    fallback: async () => null,
    fetch: (async () => {
      asked++;
      return Response.json({ error: { code: 'unauthorized', status: 401, retryable: false } }, { status: 401 });
    }) as unknown as typeof fetch,
  });
  const run = async () => { for await (const _ of p.streamChat!([{ role: 'user', content: 'x' }], {})) { /* drain */ } };
  await expect(run()).rejects.toThrow('not-configured');
  expect(asked).toBe(1);
});

/** One install over a running relay whose new process answers the other relay `startMs` after launchd took it (null = never). */
async function swap(startMs: number | null) {
  const home = mkdtempSync(join(tmpdir(), 'relay-start-')), dir = join(home, 'state/brain-relay'), calls: string[] = [], told: string[] = [], asked: string[] = [];
  let clock = 0, born = Infinity;
  const row = (gen: number, pid: number) => ({ pid, gen, buildId: relayBuild().buildId, handoverUrl: `http://127.0.0.1:${gen}`, startedAt: new Date(0).toISOString(), mainListening: gen === 1,
    running: 0, parkedKeys: [], occupancy: { backend: {}, payer: {} }, updatedAt: '', busy: false });
  writeCurrentGen(dir, 1); writePeerInfo(dir, row(1, process.pid));
  try {
    const result = await installRelayAgent({ stateDir: join(home, 'state'), home, execPath: 'bun', cliPath: 'eln' }, {
      platform: 'darwin', uid: () => 501, now: () => clock, sleep: ms => { clock += ms; }, write() {}, read: () => null, breach: d => { told.push(d); }, token: randomUUID(),
      launchctl: ([verb, what]) => { calls.push(verb === 'bootout' ? `bootout ${what!.split('.').at(-1)}` : verb!); if (verb === 'bootstrap') { born = clock; writePeerInfo(dir, row(2, process.ppid)); } return { status: 0, stdout: '', stderr: '' }; },
      probeHandover: url => url.endsWith(':1') ? row(1, process.pid) : startMs !== null && clock - born >= startMs ? row(2, process.ppid) : null,
      postHandover: (url, path) => { asked.push(`${url.at(-1)} ${path.split('/').at(-1)}`); return { ok: true }; },
    });
    return { result, calls, told, asked };
  } finally { rmSync(home, { recursive: true, force: true }); }
}

test('a live relay with a temporarily unanswered handover probe is retried before replacement', async () => {
  const home = mkdtempSync(join(tmpdir(), 'relay-probe-')), stateDir = join(home, 'state'), dir = join(stateDir, 'brain-relay');
  let clock = 0, probes = 0; const calls: string[] = [];
  const row = (gen: number, pid: number) => ({ pid, gen, buildId: relayBuild().buildId, handoverUrl: `http://127.0.0.1:${gen}`, startedAt: new Date(0).toISOString(), mainListening: gen === 1,
    running: gen === 1 ? 1 : 0, parkedKeys: [], occupancy: { backend: {}, payer: {} }, updatedAt: '', busy: gen === 1 });
  writeCurrentGen(dir, 1); writePeerInfo(dir, row(1, process.pid));
  try {
    const result = await installRelayAgent({ stateDir, home, execPath: 'bun', cliPath: 'eln' }, {
      platform: 'darwin', uid: () => 501, now: () => clock, sleep: ms => { clock += ms; }, write() {}, read: () => null, breach() {}, token: 'sim-token',
      launchctl: ([verb]) => { if (verb === 'bootstrap') writePeerInfo(dir, row(2, process.ppid)); return { status: 0, stderr: '' }; },
      probeHandover: url => url.endsWith(':1') ? (++probes === 1 ? null : row(1, process.pid)) : row(2, process.ppid),
      postHandover: (url, path) => { calls.push(`${url.at(-1)} ${path.split('/').at(-1)}`); return { ok: true }; },
    });
    expect(result.ok).toBe(true);
    expect(calls).toEqual(['1 yield', '2 take', '1 confirm']);
    expect(probes).toBe(2);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('an unanswered live relay is kept and no replacement is started', async () => {
  const home = mkdtempSync(join(tmpdir(), 'relay-probe-')), stateDir = join(home, 'state'), dir = join(stateDir, 'brain-relay');
  let clock = 0, launches = 0;
  writeCurrentGen(dir, 1);
  writePeerInfo(dir, { pid: process.pid, gen: 1, buildId: relayBuild().buildId, handoverUrl: 'http://127.0.0.1:1', startedAt: new Date(0).toISOString(), mainListening: true,
    running: 1, parkedKeys: [], occupancy: { backend: {}, payer: {} }, updatedAt: '' });
  try {
    const result = await installRelayAgent({ stateDir, home, execPath: 'bun', cliPath: 'eln' }, {
      platform: 'darwin', now: () => clock, sleep: ms => { clock += ms; }, token: 'sim-token', probeHandover: () => null,
      launchctl: () => { launches++; return { status: 0, stderr: '' }; },
    });
    expect(result.ok).toBe(false);
    expect(result.detail).toContain('handover identity cannot be verified');
    expect(clock).toBe(20_000);
    expect(launches).toBe(0);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('a new relay that a busy HQ starts slowly is kept, not restarted', async () => {
  for (const startMs of [0, 7_400, 15_000]) {   // 12-25 11:14: about 7 s, taken for dead
    const { result, calls, told, asked } = await swap(startMs);
    expect([startMs, result.ok, calls, told, asked]).toEqual([startMs, true, ['bootstrap'], [], ['1 yield', '2 take', '1 confirm']]);
  }
});

test('a new relay that never answers is taken away, the one before was never asked to stop, and the guardian is told', async () => {
  const { result, calls, told, asked } = await swap(null);
  expect([result.ok, calls, told.length, asked]).toEqual([false, ['bootstrap', 'bootout g2'], 1, []]);
  expect(result.detail).toContain('did not answer healthy on its handover port');
});
