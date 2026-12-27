// RELAY-OVERLAP-HANDOVER — real multi-process loopback simulation scenes (S1..S8).
import { afterAll, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LLMMessage, LLMStreamEvent } from '../types';
import { _resetRelayClientForTest, makeHqRelayProvider, RelayFailure } from './client';
import { generationProof, provesGeneration, readAllPeers, writeCurrentGen, writePeerInfo } from './resident';

import { cleanupRelayFixture, freePort, makePack, writeChildScript, spawnRelay, runSwapInChild, makeEnv, readStreamText, children, spawnedPids, TOKEN } from './relay-overlap-fixture';
const ROOT = mkdtempSync(join(tmpdir(), 'relay-overlap-sim-'));
afterAll(() => { cleanupRelayFixture(); rmSync(ROOT, { recursive: true, force: true }); });

describe('RELAY-OVERLAP-HANDOVER scenes', () => {
  test('S1 + gap: a long streaming answer crosses the swap and completes in full; gapMs < 1000 and gap request continues', async () => {
    _resetRelayClientForTest();
    const dir = mkdtempSync(join(ROOT, 's1-'));
    const packDir = join(dir, 'pack');
    makePack(packDir, 4);
    const script = writeChildScript(dir);
    const port = await freePort();
    const env = makeEnv(dir, packDir);

    writeCurrentGen(join(dir, 'brain-relay'), 1);
    const g1 = await spawnRelay(env, script, { port, gen: 1 });
    const url = `http://127.0.0.1:${port}`;
    const p = makeHqRelayProvider('claude', {
      url: () => url, token: () => TOKEN, capsuleBase: () => 'cap-s1',
      fallback: async () => null, mayPay: () => false, log: () => {},
    });

    // Start a long-streaming answer (simulating 10-minute answer) on g1
    const longAns = readStreamText(p, [{ role: 'user', content: 'STREAM:600' }], 's1-long');
    await Bun.sleep(120);

    // Trigger swap g1 -> g2 while the answer is streaming, and fire a connection around/inside the gap
    const swapPromise = runSwapInChild(env, script, { home: dir, stateDir: dir, port });
    const gapProvider = makeHqRelayProvider('claude', {
      url: () => url, token: () => TOKEN, capsuleBase: () => 'cap-s1-gap',
      fallback: async () => null, mayPay: () => false, log: () => {},
    });
    const gapAnsPromise = (async () => {
      await Bun.sleep(50);
      return readStreamText(gapProvider, [{ role: 'user', content: 'STREAM:20' }], 's1-gap');
    })();

    const [swapRes, fullText, gapText] = await Promise.all([swapPromise, longAns, gapAnsPromise]);
    expect(swapRes.ok).toBe(true);
    expect(swapRes.gen).toBe(2);
    expect(typeof swapRes.gapMs).toBe('number');
    expect(swapRes.gapMs!).toBeLessThan(1000); // 출처: #53159 RELAY-OVERLAP-HANDOVER S1 gap target < 1s
    expect(fullText).toBe('g1-0:g1-1:g1-2:g1-3:done');
    expect(gapText).toContain(':done');

    // Old g1 exits by itself once done
    const exitCode = await g1.proc.exited;
    expect(exitCode).toBe(0);

    const facts = readFileSync(join(dir, 'brain-relay/resident.jsonl'), 'utf8');
    expect(facts).toContain('"event":"swap-done"');
    expect(facts).toContain('"event":"overlap-exit"');
  }, 20_000);

  test('S2: a conversation waiting for a tool result during the swap continues on the old process via proxy and completes', async () => {
    _resetRelayClientForTest();
    const dir = mkdtempSync(join(ROOT, 's2-'));
    const packDir = join(dir, 'pack');
    makePack(packDir, 4);
    const script = writeChildScript(dir);
    const port = await freePort();
    const env = makeEnv(dir, packDir);

    writeCurrentGen(join(dir, 'brain-relay'), 1);
    const g1 = await spawnRelay(env, script, { port, gen: 1 });
    const url = `http://127.0.0.1:${port}`;
    const p = makeHqRelayProvider('claude', {
      url: () => url, token: () => TOKEN, capsuleBase: () => 'cap-s2',
      fallback: async () => null, mayPay: () => false, log: () => {},
    });

    // Turn 1: parks on g1 with a tool_call
    const calls: string[] = [];
    for await (const e of p.streamChat!([{ role: 'user', content: 'TOOL_TURN' }], { sessionId: 's2-sess' })) {
      if (e.type === 'tool_call') calls.push(e.id);
    }
    expect(calls).toEqual(['tc-1']);

    // Swap g1 -> g2 while session is parked on g1
    const swapRes = await runSwapInChild(env, script, { home: dir, stateDir: dir, port });
    expect(swapRes.ok).toBe(true);
    expect(swapRes.gen).toBe(2);

    // Turn 2: capsule sends tool_result to main port (now g2) -> proxied to g1 -> completes on g1!
    const turn2 = await readStreamText(p, [
      { role: 'user', content: 'TOOL_TURN' },
      { role: 'assistant', content: [{ type: 'tool_use', id: 'tc-1', name: 'RunShell', input: { command: 'echo ok' } }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tc-1', content: 'ok' }] },
    ], 's2-sess');
    expect(turn2).toBe('g1:tool-done');

    const exitCode = await g1.proc.exited;
    expect(exitCode).toBe(0);
    const facts = readFileSync(join(dir, 'brain-relay/resident.jsonl'), 'utf8');
    expect(facts).toContain('"event":"handover-proxy"');
  }, 20_000);

  test('S3: the new relay does not come up -> old keeps serving, no request refused', async () => {
    _resetRelayClientForTest();
    const dir = mkdtempSync(join(ROOT, 's3-'));
    const packDir = join(dir, 'pack');
    makePack(packDir, 4);
    const script = writeChildScript(dir);
    const port = await freePort();
    const env = makeEnv(dir, packDir);

    writeCurrentGen(join(dir, 'brain-relay'), 1);
    const g1 = await spawnRelay(env, script, { port, gen: 1 });
    const url = `http://127.0.0.1:${port}`;
    const p = makeHqRelayProvider('claude', {
      url: () => url, token: () => TOKEN, capsuleBase: () => 'cap-s3',
      fallback: async () => null, mayPay: () => false, log: () => {},
    });

    const swapRes = await runSwapInChild(env, script, { home: dir, stateDir: dir, port, failNew: true });
    expect(swapRes.ok).toBe(false);

    const ans = await readStreamText(p, [{ role: 'user', content: 'STREAM:20' }], 's3-sess');
    expect(ans).toBe('g1-0:g1-1:g1-2:g1-3:done');
    const facts = readFileSync(join(dir, 'brain-relay/resident.jsonl'), 'utf8');
    expect(facts).toContain('"event":"swap-fallback"');
    g1.proc.kill('SIGKILL');
  }, 20_000);

  test('S4: a swap starts while a previous generation is still draining -> all three answer correctly', async () => {
    _resetRelayClientForTest();
    const dir = mkdtempSync(join(ROOT, 's4-'));
    const packDir = join(dir, 'pack');
    makePack(packDir, 6);
    const script = writeChildScript(dir);
    const port = await freePort();
    const env = makeEnv(dir, packDir);

    writeCurrentGen(join(dir, 'brain-relay'), 1);
    const g1 = await spawnRelay(env, script, { port, gen: 1 });
    const url = `http://127.0.0.1:${port}`;
    const p1 = makeHqRelayProvider('claude', { url: () => url, token: () => TOKEN, capsuleBase: () => 'cap-s4-1', fallback: async () => null, mayPay: () => false, log: () => {} });
    const p2 = makeHqRelayProvider('claude', { url: () => url, token: () => TOKEN, capsuleBase: () => 'cap-s4-2', fallback: async () => null, mayPay: () => false, log: () => {} });
    const p3 = makeHqRelayProvider('claude', { url: () => url, token: () => TOKEN, capsuleBase: () => 'cap-s4-3', fallback: async () => null, mayPay: () => false, log: () => {} });

    // Park a turn on g1
    for await (const _ of p1.streamChat!([{ role: 'user', content: 'TOOL_TURN' }], { sessionId: 's4-1' })) { /* park */ }

    // Swap g1 -> g2 (g1 still draining with parked s4-1)
    const sw1 = await runSwapInChild(env, script, { home: dir, stateDir: dir, port });
    expect(sw1.ok).toBe(true);
    expect(sw1.gen).toBe(2);

    // Park a turn on g2
    for await (const _ of p2.streamChat!([{ role: 'user', content: 'TOOL_TURN' }], { sessionId: 's4-2' })) { /* park */ }

    // Swap g2 -> g3 while g1 AND g2 are both still draining
    const sw2 = await runSwapInChild(env, script, { home: dir, stateDir: dir, port });
    expect(sw2.ok).toBe(true);
    expect(sw2.gen).toBe(3);

    // Check status endpoint lists all 3 live generations
    const statusRes = await fetch(`${url}/v1/brain/relay/status`, { headers: { authorization: `Bearer ${TOKEN}` } });
    const statusJson = await statusRes.json() as { generations: { gen: number; mainListening: boolean; parked: number }[] };
    expect(statusJson.generations.map(g => g.gen).sort()).toEqual([1, 2, 3]);
    expect(statusJson.generations.find(g => g.gen === 1)?.mainListening).toBe(false);
    expect(statusJson.generations.find(g => g.gen === 2)?.mainListening).toBe(false);
    expect(statusJson.generations.find(g => g.gen === 3)?.mainListening).toBe(true);

    // Complete parked on g1, parked on g2, and fresh on g3
    const [a1, a2, a3] = await Promise.all([
      readStreamText(p1, [
        { role: 'user', content: 'TOOL_TURN' },
        { role: 'assistant', content: [{ type: 'tool_use', id: 'tc-1', name: 'RunShell', input: { command: 'echo ok' } }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tc-1', content: 'ok' }] },
      ], 's4-1'),
      readStreamText(p2, [
        { role: 'user', content: 'TOOL_TURN' },
        { role: 'assistant', content: [{ type: 'tool_use', id: 'tc-1', name: 'RunShell', input: { command: 'echo ok' } }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tc-1', content: 'ok' }] },
      ], 's4-2'),
      readStreamText(p3, [{ role: 'user', content: 'STREAM:20' }], 's4-3'),
    ]);
    expect(a1).toBe('g1:tool-done');
    expect(a2).toBe('g2:tool-done');
    expect(a3).toBe('g3-0:g3-1:g3-2:g3-3:done');
    expect(await g1.proc.exited).toBe(0);
  }, 25_000);

  test('S5: the old process is killed during overlap -> its parked session gets relay-session-lost (retryable) and is audited as lost', async () => {
    _resetRelayClientForTest();
    const dir = mkdtempSync(join(ROOT, 's5-'));
    const packDir = join(dir, 'pack');
    makePack(packDir, 4);
    const script = writeChildScript(dir);
    const port = await freePort();
    const env = makeEnv(dir, packDir);

    writeCurrentGen(join(dir, 'brain-relay'), 1);
    const g1 = await spawnRelay(env, script, { port, gen: 1 });
    const url = `http://127.0.0.1:${port}`;
    const p = makeHqRelayProvider('claude', { url: () => url, token: () => TOKEN, capsuleBase: () => 'cap-s5', fallback: async () => null, mayPay: () => false, log: () => {} });

    for await (const _ of p.streamChat!([{ role: 'user', content: 'TOOL_TURN' }], { sessionId: 's5-sess' })) { /* park */ }
    for await (const _ of p.streamChat!([{ role: 'user', content: 'TOOL_TURN' }], { sessionId: 's5-sess-2' })) { /* park */ }
    const sw = await runSwapInChild(env, script, { home: dir, stateDir: dir, port });
    expect(sw.ok).toBe(true);

    // Kill old process g1 during overlap
    g1.proc.kill('SIGKILL');
    await g1.proc.exited;

    // Direct POST with parked session key returns 503 relay-session-lost (retryable: true)
    const body = {
      capsule: 'cap-s5',
      conversation: createHash('sha256').update('s5-sess').digest('hex').slice(0, 10),
      backend: 'claude',
      messages: [{ role: 'user', content: 'STREAM:20' }],
    };
    const r1 = await fetch(`${url}/v1/brain/relay`, {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    expect(r1.status).toBe(503);
    const errJson = await r1.json() as { error: { code: string; retryable: boolean } };
    expect(errJson.error.code).toBe('relay-session-lost');
    expect(errJson.error.retryable).toBe(true);

    // Second parked session on the same dead old relay is ALSO reported lost
    const r2 = await fetch(`${url}/v1/brain/relay`, {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        capsule: 'cap-s5',
        conversation: createHash('sha256').update('s5-sess-2').digest('hex').slice(0, 10),
        backend: 'claude',
        messages: [{ role: 'user', content: 'STREAM:20' }],
      }),
    });
    expect(r2.status).toBe(503);
    const errJson2 = await r2.json() as { error: { code: string; retryable: boolean } };
    expect(errJson2.error.code).toBe('relay-session-lost');

    const audit = readFileSync(join(dir, 'brain-relay/audit.jsonl'), 'utf8');
    expect(audit).toContain('"code":"lost"');

    // Retry succeeds afresh on g2
    const ans = await readStreamText(p, [{ role: 'user', content: 'STREAM:20' }], 's5-sess');
    expect(ans).toBe('g2-0:g2-1:g2-2:g2-3:done');
  }, 20_000);

  test('S6: a revoked spot key is refused by both processes (direct and via proxy)', async () => {
    _resetRelayClientForTest();
    const dir = mkdtempSync(join(ROOT, 's6-'));
    const packDir = join(dir, 'pack');
    makePack(packDir, 4);
    const script = writeChildScript(dir);
    const port = await freePort();
    const env = makeEnv(dir, packDir);

    const spotToken = 'esk_test_spot_key_123456';
    const sha = createHash('sha256').update(spotToken).digest('hex');
    const ledgerPath = join(dir, 'spot-keys.json');
    writeFileSync(ledgerPath, JSON.stringify([{ sha, revoked: false, backends: ['claude'] }]));

    writeCurrentGen(join(dir, 'brain-relay'), 1);
    const g1 = await spawnRelay(env, script, { port, gen: 1 });
    const url = `http://127.0.0.1:${port}`;
    const p = makeHqRelayProvider('claude', { url: () => url, token: () => spotToken, capsuleBase: () => 'cap-s6', fallback: async () => null, mayPay: () => false, log: () => {} });

    // Park a turn on g1 using the spot key
    for await (const _ of p.streamChat!([{ role: 'user', content: 'TOOL_TURN' }], { sessionId: 's6-sess' })) { /* park */ }
    const sw = await runSwapInChild(env, script, { home: dir, stateDir: dir, port });
    expect(sw.ok).toBe(true);

    // Revoke the spot key in the shared ledger
    writeFileSync(ledgerPath, JSON.stringify([{ sha, revoked: true, backends: ['claude'] }]));

    // 1. Proxied request (for parked s6-sess on g1) is refused 401 by g1
    const conv = createHash('sha256').update('s6-sess').digest('hex').slice(0, 10);
    const proxied = await fetch(`${url}/v1/brain/relay`, {
      method: 'POST',
      headers: { authorization: `Bearer ${spotToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ capsule: 'cap-s6', conversation: conv, backend: 'claude', messages: [{ role: 'user', content: 'TOOL_TURN' }] }),
    });
    expect(proxied.status).toBe(401);

    // 2. Direct request (new session on g2) is refused 401 by g2
    const direct = await fetch(`${url}/v1/brain/relay`, {
      method: 'POST',
      headers: { authorization: `Bearer ${spotToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ capsule: 'cap-s6-new', backend: 'claude', messages: [{ role: 'user', content: 'STREAM:20' }] }),
    });
    expect(direct.status).toBe(401);
    g1.proc.kill('SIGKILL');
  }, 20_000);

  test('S7: caps add up across processes (max_sessions=2, 1 on old -> new admits 1 and refuses next)', async () => {
    _resetRelayClientForTest();
    const dir = mkdtempSync(join(ROOT, 's7-'));
    const packDir = join(dir, 'pack');
    makePack(packDir, 2);
    const script = writeChildScript(dir);
    const port = await freePort();
    const env = makeEnv(dir, packDir);

    writeCurrentGen(join(dir, 'brain-relay'), 1);
    const g1 = await spawnRelay(env, script, { port, gen: 1 });
    const url = `http://127.0.0.1:${port}`;
    const p1 = makeHqRelayProvider('claude', { url: () => url, token: () => TOKEN, capsuleBase: () => 'cap-s7-1', fallback: async () => null, mayPay: () => false, log: () => {} });

    // Hold 1 parked slot on g1
    for await (const _ of p1.streamChat!([{ role: 'user', content: 'TOOL_TURN' }], { sessionId: 's7-1' })) { /* park */ }
    const sw = await runSwapInChild(env, script, { home: dir, stateDir: dir, port });
    expect(sw.ok).toBe(true);
    await Bun.sleep(250); // let peer occupancy settle

    // New g2 admits 1 parked slot (total = 1 + 1 = 2)
    const p2 = makeHqRelayProvider('claude', { url: () => url, token: () => TOKEN, capsuleBase: () => 'cap-s7-2', fallback: async () => null, mayPay: () => false, log: () => {} });
    for await (const _ of p2.streamChat!([{ role: 'user', content: 'TOOL_TURN' }], { sessionId: 's7-2' })) { /* park */ }

    // Next turn on g2 is refused (saturated 429)
    const r3 = await fetch(`${url}/v1/brain/relay`, {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ capsule: 'cap-s7-3', backend: 'claude', messages: [{ role: 'user', content: 'STREAM:20' }] }),
    });
    expect(r3.status).toBe(429);
    g1.proc.kill('SIGKILL');
  }, 20_000);

  test('S8a: first swap from legacy-mode process (g0 -> g1) goes idle within drain_ms -> swaps, 0 cut', async () => {
    _resetRelayClientForTest();
    const dir = mkdtempSync(join(ROOT, 's8a-'));
    const packDir = join(dir, 'pack');
    makePack(packDir, 4);
    const script = writeChildScript(dir);
    const port = await freePort();
    const env = makeEnv(dir, packDir);

    // Start legacy g0 process (no current-gen, no handover listener)
    const g0 = await spawnRelay(env, script, { port, gen: 0, legacy: true });
    const url = `http://127.0.0.1:${port}`;
    const p = makeHqRelayProvider('claude', { url: () => url, token: () => TOKEN, capsuleBase: () => 'cap-s8a', fallback: async () => null, mayPay: () => false, log: () => {} });

    const streamAns = readStreamText(p, [{ role: 'user', content: 'STREAM:400' }], 's8a-sess');
    await Bun.sleep(100);

    const swapRes = await runSwapInChild(env, script, { home: dir, stateDir: dir, port, legacyProc: g0.proc, firstCut: true, drainMs: 500 });
    expect(swapRes.ok).toBe(true);
    expect(swapRes.gen).toBe(1);
    expect(await streamAns).toBe('legacy-ok');

    // g1 is now serving on the main port
    const nextAns = await readStreamText(p, [{ role: 'user', content: 'STREAM:20' }], 's8a-after');
    expect(nextAns).toBe('g1-0:g1-1:g1-2:g1-3:done');

    const facts = readFileSync(join(dir, 'brain-relay/resident.jsonl'), 'utf8')
      .trim().split('\n').map(l => JSON.parse(l) as Record<string, unknown>);
    const firstSwap = facts.find(f => f.event === 'first-swap');
    expect(firstSwap).toMatchObject({ event: 'first-swap', attempted: true, cut: 0, swapped: true });
    expect(typeof firstSwap?.busyAtStart).toBe('number');
    expect(typeof firstSwap?.drainedMs).toBe('number');
  }, 20_000);

  test('S8b: automatic checks leave 13 legacy answers serving; explicit first cut records them and next swap cuts none', async () => {
    const dir = mkdtempSync(join(ROOT, 's8b-'));
    const packDir = join(dir, 'pack');
    makePack(packDir, 20);
    const script = writeChildScript(dir);
    const port = await freePort();
    const env = makeEnv(dir, packDir);
    const g0 = await spawnRelay(env, script, { port, gen: 0, legacy: true });
    const url = `http://127.0.0.1:${port}`;
    const ask = (n: string, ms: number) => fetch(`${url}/v1/brain/relay`, {
      method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ capsule: n, backend: 'claude', messages: [{ role: 'user', content: `STREAM:${ms}` }] }),
    });
    const streams = await Promise.all(Array.from({ length: 13 }, (_, i) => ask(`long-${i}`, 30_000)));
    expect(streams.every(r => r.status === 200)).toBe(true);
    for (let i = 0; i < 5; i++) {
      const check = await runSwapInChild(env, script, { home: dir, stateDir: dir, port, legacyProc: g0.proc, drainMs: 100 });
      expect(check.ok).toBe(false);
      expect(check.spawnedPids).toEqual([]);
      const answer = await ask(`check-${i}`, 10);
      expect(answer.status).toBe(200);
      await answer.text();
    }
    const first = await runSwapInChild(env, script, { home: dir, stateDir: dir, port, legacyProc: g0.proc, firstCut: true, drainMs: 100 });
    expect(first.ok).toBe(true);
    expect(first.gen).toBe(1);
    const facts = readFileSync(join(dir, 'brain-relay/resident.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
    expect(facts.find(f => f.event === 'first-swap')).toMatchObject({ attempted: true, cut: 13, swapped: true });
    const next = await runSwapInChild(env, script, { home: dir, stateDir: dir, port });
    expect(next.ok).toBe(true);
    expect(next.gen).toBe(2);
    const after = readFileSync(join(dir, 'brain-relay/resident.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
    expect(after.filter(f => f.event === 'first-swap')).toHaveLength(1);
    expect(after.some(f => f.event === 'swap-done' && f.fromGen === 1 && f.toGen === 2)).toBe(true);
    for (const stream of streams) await stream.body?.cancel().catch(() => {});
  }, 30_000);

  test('S9: every child process argv spawned during a swap contains no key', async () => {
    _resetRelayClientForTest();
    const dir = mkdtempSync(join(ROOT, 's9-'));
    const packDir = join(dir, 'pack');
    makePack(packDir, 4);
    const script = writeChildScript(dir);
    const port = await freePort();
    const env = makeEnv(dir, packDir);

    writeCurrentGen(join(dir, 'brain-relay'), 1);
    const g1 = await spawnRelay(env, script, { port, gen: 1 });

    const sw = await runSwapInChild(env, script, { home: dir, stateDir: dir, port, spySpawn: true });
    expect(sw.ok).toBe(true);
    expect(sw.spawnedArgvs!.length).toBeGreaterThan(0);
    for (const argv of sw.spawnedArgvs!) {
      for (const arg of argv) {
        expect(arg).not.toContain(TOKEN);
      }
    }
    expect(await g1.proc.exited).toBe(0);
  }, 20_000);

  test('S10: an idle g1, take of g2 fails -> g1 does not exit and serves requests again on the main port', async () => {
    _resetRelayClientForTest();
    const dir = mkdtempSync(join(ROOT, 's10-'));
    const packDir = join(dir, 'pack');
    makePack(packDir, 4);
    const script = writeChildScript(dir);
    const port = await freePort();
    const env = makeEnv(dir, packDir);

    writeCurrentGen(join(dir, 'brain-relay'), 1);
    const g1 = await spawnRelay(env, script, { port, gen: 1, takeConfirmMs: 400 });
    const url = `http://127.0.0.1:${port}`;
    const p = makeHqRelayProvider('claude', { url: () => url, token: () => TOKEN, capsuleBase: () => 'cap-s10', fallback: async () => null, mayPay: () => false, log: () => {} });

    // 1. Idle g1, g2 take fails during swap -> g1 stays alive and serves again
    const sw = await runSwapInChild(env, script, { home: dir, stateDir: dir, port, failTake: true });
    expect(sw.ok).toBe(false);

    const ans1 = await readStreamText(p, [{ role: 'user', content: 'STREAM:20' }], 's10-1');
    expect(ans1).toBe('g1-0:g1-1:g1-2:g1-3:done');

    // 2. Direct yield without confirm or resume -> g1 self-rebinds main port after takeConfirmMs
    const yRes = await fetch(`${g1.handoverUrl}/v1/brain/relay/handover/yield`, {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(yRes.status).toBe(200);
    await Bun.sleep(600);
    const ans2 = await readStreamText(p, [{ role: 'user', content: 'STREAM:20' }], 's10-2');
    expect(ans2).toBe('g1-0:g1-1:g1-2:g1-3:done');
  }, 20_000);

  test('swap resolves a backend-only token and refuses a missing token before starting a generation', async () => {
    const dir = mkdtempSync(join(ROOT, 's-secret-'));
    const packDir = join(dir, 'pack');
    makePack(packDir, 4);
    const script = writeChildScript(dir);
    const port = await freePort();
    const env = makeEnv(dir, packDir);
    writeCurrentGen(join(dir, 'brain-relay'), 1);
    const g1 = await spawnRelay(env, script, { port, gen: 1 });
    const missing = await runSwapInChild(env, script, { home: dir, stateDir: dir, port, noToken: true });
    expect(missing.ok).toBe(false);
    expect(missing.detail).toContain('no token');
    expect(missing.spawnedPids).toEqual([]);
    expect(readFileSync(join(dir, 'brain-relay/current-gen'), 'utf8').trim()).toBe('1');
    const backend = await runSwapInChild(env, script, { home: dir, stateDir: dir, port, secretBackend: true });
    expect(backend.ok).toBe(true);
    expect(backend.gen).toBe(2);
    expect(await g1.proc.exited).toBe(0);
  }, 20_000);

  test('first swap restores the legacy relay when take fails', async () => {
    const dir = mkdtempSync(join(ROOT, 's-legacy-restore-'));
    const packDir = join(dir, 'pack');
    makePack(packDir, 4);
    const script = writeChildScript(dir);
    const port = await freePort();
    const env = makeEnv(dir, packDir);
    const g0 = await spawnRelay(env, script, { port, gen: 0, legacy: true });
    const result = await runSwapInChild(env, script, { home: dir, stateDir: dir, port, legacyProc: g0.proc, firstCut: true, drainMs: 100, failTake: true });
    expect(result.ok).toBe(false);
    expect(result.detail).toContain('legacy g0 restored and answering');
    expect(readFileSync(join(dir, 'Library/LaunchAgents/com.elanous.brain-relay.plist'), 'utf8')).toBe('<plist/>');
    const p = makeHqRelayProvider('claude', { url: () => `http://127.0.0.1:${port}`, token: () => TOKEN, capsuleBase: () => 'cap-restored', fallback: async () => null, mayPay: () => false, log: () => {} });
    expect(await readStreamText(p, [{ role: 'user', content: 'STREAM:20' }], 'after')).toBe('legacy-ok');
  }, 20_000);

  test('failed legacy restoration raises a guardian breach', async () => {
    const dir = mkdtempSync(join(ROOT, 's-legacy-breach-'));
    const packDir = join(dir, 'pack');
    makePack(packDir, 4);
    const script = writeChildScript(dir);
    const port = await freePort();
    const env = makeEnv(dir, packDir);
    const g0 = await spawnRelay(env, script, { port, gen: 0, legacy: true });
    const result = await runSwapInChild(env, script, { home: dir, stateDir: dir, port, legacyProc: g0.proc, firstCut: true, drainMs: 100, failTake: true, failRestore: true });
    expect(result.ok).toBe(false);
    expect(result.breaches).toHaveLength(1);
    expect(result.breaches![0]).toContain('BREACH: legacy g0');
  }, 20_000);

  test('a stale generation record is repaired from the live main listener before the next swap', async () => {
    const dir = mkdtempSync(join(ROOT, 's-gen-mismatch-'));
    const packDir = join(dir, 'pack');
    makePack(packDir, 4);
    const script = writeChildScript(dir);
    const port = await freePort();
    const env = makeEnv(dir, packDir);
    writeCurrentGen(join(dir, 'brain-relay'), 2);
    const g2 = await spawnRelay(env, script, { port, gen: 2 });
    writeCurrentGen(join(dir, 'brain-relay'), 1);
    const result = await runSwapInChild(env, script, { home: dir, stateDir: dir, port });
    expect(result.ok).toBe(true);
    expect(result.gen).toBe(3);
    const facts = readFileSync(join(dir, 'brain-relay/resident.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
    expect(facts.some(f => f.event === 'generation-recovered' && f.recordedGen === 1 && f.currentGen === 2)).toBe(true);
    expect(readFileSync(join(dir, 'brain-relay/current-gen'), 'utf8').trim()).toBe('3');
    const health = await fetch(`http://127.0.0.1:${port}/v1/brain/relay/health`);
    expect((await health.json() as { pid: number }).pid).not.toBe(g2.pid);
  }, 20_000);

  test('close all sessions of a capsule reaches old draining generations too', async () => {
    _resetRelayClientForTest();
    const dir = mkdtempSync(join(ROOT, 's-close-'));
    const packDir = join(dir, 'pack');
    makePack(packDir, 4);
    const script = writeChildScript(dir);
    const port = await freePort();
    const env = makeEnv(dir, packDir);

    writeCurrentGen(join(dir, 'brain-relay'), 1);
    const g1 = await spawnRelay(env, script, { port, gen: 1 });
    const url = `http://127.0.0.1:${port}`;
    const p = makeHqRelayProvider('claude', { url: () => url, token: () => TOKEN, capsuleBase: () => 'cap-close', fallback: async () => null, mayPay: () => false, log: () => {} });

    for await (const _ of p.streamChat!([{ role: 'user', content: 'TOOL_TURN' }], {})) { /* park default conversation on g1 */ }
    const sw = await runSwapInChild(env, script, { home: dir, stateDir: dir, port });
    expect(sw.ok).toBe(true);
    for await (const _ of p.streamChat!([{ role: 'user', content: 'TOOL_TURN' }], { sessionId: 'c-sess-2' })) { /* park named conversation on g2 */ }

    // Close all sessions of cap-close (no conversation field) -> reaches g1 and ends parked session so g1 exits 0
    const closeRes = await fetch(`${url}/v1/brain/relay/close`, {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ capsule: 'cap-close' }),
    });
    expect(closeRes.status).toBe(200);
    const closeJson = await closeRes.json() as { ok: boolean; parkedEnded: number };
    expect(closeJson.ok).toBe(true);
    expect(closeJson.parkedEnded).toBeGreaterThanOrEqual(2);
    expect(await g1.proc.exited).toBe(0);
  }, 20_000);

  const parkOn = async (p: ReturnType<typeof makeHqRelayProvider>, sessionId: string) => { for await (const _ of p.streamChat!([{ role: 'user', content: 'TOOL_TURN' }], { sessionId })) { /* its tool runs */ } };
  const TOOL_BACK: LLMMessage[] = [
    { role: 'user', content: 'TOOL_TURN' },
    { role: 'assistant', content: [{ type: 'tool_use', id: 'tc-1', name: 'RunShell', input: { command: 'echo ok' } }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tc-1', content: 'ok' }] },
  ];
  const world = async (name: string, max = 6) => {
    _resetRelayClientForTest();
    const dir = mkdtempSync(join(ROOT, `${name}-`)), packDir = join(dir, 'pack');
    makePack(packDir, max);
    const script = writeChildScript(dir), port = await freePort(), env = makeEnv(dir, packDir), url = `http://127.0.0.1:${port}`;
    writeCurrentGen(join(dir, 'brain-relay'), 1);
    const as = (capsule: string) => makeHqRelayProvider('claude', { url: () => url, token: () => TOKEN, capsuleBase: () => capsule, fallback: async () => null, mayPay: () => false, log: () => {} });
    return { dir, script, port, env, url, as, swap: () => runSwapInChild(env, script, { home: dir, stateDir: dir, port }) };
  };

  test('ONLY-THIS-COMPUTER: the handover door listens on loopback, wants the key, and opens nothing but a waiting conversation', async () => {
    const w = await world('door');
    const g1 = await spawnRelay(w.env, w.script, { port: w.port, gen: 1 });
    const door = new URL(g1.handoverUrl!);
    expect(door.hostname).toBe('127.0.0.1');
    const outside = Object.values(networkInterfaces()).flat().filter(a => a && a.family === 'IPv4' && !a.internal).map(a => a!.address);
    expect(outside).not.toEqual([]);
    for (const address of outside)
      expect(await fetch(`http://${address}:${door.port}/v1/brain/relay/health`, { signal: AbortSignal.timeout(2_000) }).then(() => 'answered', () => 'no answer')).toBe('no answer');
    const post = (path: string, headers: Record<string, string> = {}) => fetch(new URL(path, door), { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ capsule: 'c', backend: 'claude', messages: [{ role: 'user', content: 'STREAM:20' }] }) }).then(r => r.status);
    const key = { authorization: `Bearer ${TOKEN}` }, peer = { 'x-elanous-relay-peer': '127.0.0.1' };
    for (const step of ['yield', 'take', 'confirm', 'resume']) {
      expect(await post(`/v1/brain/relay/handover/${step}`)).toBe(401);
      expect(await post(`/v1/brain/relay/handover/${step}`, { authorization: 'Bearer wrong' })).toBe(401);
    }
    expect(await post('/v1/brain/relay', { ...peer })).toBe(401);
    expect(await post('/v1/brain/relay', { ...peer, authorization: 'Bearer wrong' })).toBe(401);
    expect(await post('/v1/brain/relay', key)).toBe(403);   // it must say which computer it speaks for
    expect(await post('/v1/brain/relay/ask', { ...key, ...peer })).toBe(404);
    // and it is still the one relay that serves
    expect(await readStreamText(w.as('cap-door'), [{ role: 'user', content: 'STREAM:20' }], 'd')).toBe('g1-0:g1-1:g1-2:g1-3:done');
  }, 20_000);

  test('ASKS-WHO-IT-IS: a program that took the port of a relay that went gets no key', async () => {
    const w = await world('impostor');
    const heard: (string | null)[] = [];
    // It names the right process and generation, but it cannot prove the key.
    const impostor = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: q => { heard.push(q.headers.get('authorization')); return Response.json({ pid: process.pid, gen: 1, mainListening: true, proof: 'f'.repeat(64) }); } });
    const conv = createHash('sha256').update('was-there').digest('hex').slice(0, 10);
    writeCurrentGen(join(w.dir, 'brain-relay'), 2);
    await spawnRelay(w.env, w.script, { port: w.port, gen: 2 });
    writePeerInfo(join(w.dir, 'brain-relay'), { pid: process.pid, gen: 1, buildId: 'x', handoverUrl: `http://127.0.0.1:${impostor.port}`, startedAt: '', mainListening: false, running: 0,
      parkedKeys: [`relay:127.0.0.1/cap-imp#${conv}`], occupancy: { backend: {}, payer: {} }, updatedAt: '' });
    const r = await fetch(`${w.url}/v1/brain/relay`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ capsule: 'cap-imp', conversation: conv, backend: 'claude', messages: [{ role: 'user', content: 'STREAM:20' }] }) });
    expect(r.status).toBe(503);
    expect(await r.json()).toMatchObject({ error: { code: 'relay-session-lost', retryable: true } });
    // a swap that finds it there does not tell it the key either
    writePeerInfo(join(w.dir, 'brain-relay'), { pid: process.pid, gen: 2, buildId: 'x', handoverUrl: `http://127.0.0.1:${impostor.port}`, startedAt: '', mainListening: true, running: 0, parkedKeys: [], occupancy: { backend: {}, payer: {} }, updatedAt: '' });
    expect((await w.swap()).ok).toBe(true);
    impostor.stop(true);
    expect(heard).not.toEqual([]);
    expect(heard.filter(Boolean)).toEqual([]);
  }, 20_000);

  test('a proof is for one question, one process and one generation, and a peer file with another address is not read', () => {
    const want = { pid: 7, gen: 3 }, h = { ...want, proof: generationProof(TOKEN, 'n1', 7, 3) };
    expect(provesGeneration(h, TOKEN, 'n1', want)).toBe(true);
    expect(provesGeneration(h, TOKEN, 'n2', want)).toBe(false);
    expect(provesGeneration(h, 'other', 'n1', want)).toBe(false);
    expect(provesGeneration({ ...h, pid: 8 }, TOKEN, 'n1', { pid: 8, gen: 3 })).toBe(false);
    expect(provesGeneration({ ...want }, TOKEN, 'n1', want)).toBe(false);
    const dir = mkdtempSync(join(ROOT, 'addr-'));
    for (const [i, handoverUrl] of ['http://100.64.0.9:80', 'http://127.0.0.1.example.com:80', 'http://127.0.0.1:80@example.com', 'https://example.com', 'http://127.0.0.1:81'].entries())
      writePeerInfo(dir, { pid: i + 1, gen: 1, buildId: 'x', handoverUrl, startedAt: '', mainListening: false, running: 0, parkedKeys: [], occupancy: { backend: {}, payer: {} }, updatedAt: '' });
    expect(readAllPeers(dir).map(p => p.handoverUrl)).toEqual(['http://127.0.0.1:81']);
  });

  test('LEAVES-WHEN-ITS-OWN-ANSWERS-END: the old relay goes while the new one is busy, and no answer of either is cut', async () => {
    const w = await world('leave');
    const g1 = await spawnRelay(w.env, w.script, { port: w.port, gen: 1 });
    const old = readStreamText(w.as('cap-a'), [{ role: 'user', content: 'STREAM:2500' }], 'a');
    await Bun.sleep(150);
    expect((await w.swap()).ok).toBe(true);
    let newEnded = false;
    const next = readStreamText(w.as('cap-b'), [{ role: 'user', content: 'STREAM:9000' }], 'b').finally(() => { newEnded = true; });
    expect(await old).toBe('g1-0:g1-1:g1-2:g1-3:done');
    expect(await g1.proc.exited).toBe(0);
    expect(newEnded).toBe(false);
    expect(await next).toBe('g2-0:g2-1:g2-2:g2-3:done');
  }, 30_000);

  test('PAST-ITS-TIME: a tool that never comes back does not keep the old relay, the answer it is giving still ends, and that conversation goes on at the new one', async () => {
    const w = await world('ceiling');
    const g1 = await spawnRelay(w.env, w.script, { port: w.port, gen: 1, overlapMaxMs: 300 });
    const waits = w.as('cap-w');
    await parkOn(waits, 'w');
    const answer = readStreamText(w.as('cap-r'), [{ role: 'user', content: 'STREAM:4000' }], 'r');
    await Bun.sleep(150);
    expect((await w.swap()).ok).toBe(true);
    await Bun.sleep(700);
    expect(g1.proc.exitCode).toBeNull();
    expect(await readStreamText(waits, TOOL_BACK, 'w')).toBe('g2:tool-done');
    expect(await answer).toBe('g1-0:g1-1:g1-2:g1-3:done');
    expect(await g1.proc.exited).toBe(0);
    expect(readFileSync(join(w.dir, 'brain-relay/resident.jsonl'), 'utf8')).toContain('"reason":"ceiling"');
  }, 30_000);
});
