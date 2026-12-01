// MAIL-RELAY-ON-SSE (0.4.6 P1 · SCHEDULE-TIME-MAP.md §②-3 #33 · §⑤) E4 sim:
// Verifies the real post office SSE `/events` stream + `trigger-events.jsonl` (`topic: msg.posted`)
// + single `startSseMailRelay` subscriber + `triggersForEvent` (`event` / `mail-from` predicates)
// + duplicate post office & legacy 1-min/rc=1 poller audits + required failure paths.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { evaluatePredicate, type ConditionProbes } from '../../loops/trigger-conditions.js';
import { triggerEventLedgerPath } from '../../loops/trigger-events.js';
import { listTriggers, openTriggerRegistry, registerTrigger, triggersForEvent, type TriggerDecl } from '../../loops/trigger-registry.js';
import { startMsgSseServer } from '../../msg/msg-sse-server.js';
import { openMsgStore, openMsgStoreReadOnly } from '../../msg/msg-store.js';
import {
  auditDuplicatePostOffices,
  auditLegacyMailPollers,
  buildMailRelayEventPredicate,
  computeP95LatencyMs,
  findRelayedMessageByOrigin,
  msgStoreAsRemotePort,
  msgStoreAsTargetPort,
  startSseMailRelay,
} from './index.js';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function waitUntil(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 8_000; // 출처: SCHEDULE-TIME-MAP.md §⑤ (p95 <= 30s; local loopback sim ceiling 8s)
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for SSE relay condition');
    await Bun.sleep(20);
  }
}

function makeEventTriggerDecl(graphId: string, predicate: ReturnType<typeof buildMailRelayEventPredicate>): TriggerDecl {
  return {
    graphId,
    file: `graphs/triggers/${graphId}.yaml`,
    owner: 'TC',
    condition: { predicate, cooldownMin: 0, onMaxWait: 'fire' }, // 출처: src/loops/host-schedule-internal.test.ts:136
    goal: { kind: 'file-mtime', path: `{stateRoot}/${graphId}.stamp` },
    goalDeadlineMin: 5, // 출처: src/loops/host-schedule-internal.test.ts:25
    maxAttempts: 2, // 출처: src/loops/host-schedule-internal.test.ts:25
    backoffSec: [60], // 출처: src/loops/host-schedule-internal.test.ts:25
    cutoverAfter: 0,
    staleAfterMin: 10, // 출처: src/loops/host-schedule-internal.test.ts:26
  };
}

describe('MAIL-RELAY-ON-SSE E4 sim', () => {
  test('one SSE /events subscriber relays cross-kingdom mail with origin tags, reply threads, loop/dup guards, p95 < 30s, and wakes event/mail-from triggers', async () => {
    const dir = makeTempDir('mail-relay-sse-e4-');
    const remoteDbPath = join(dir, 'remote', 'msg', 'messages.db');
    const hqStateRoot = join(dir, 'hq');
    const hqDbPath = join(hqStateRoot, 'msg', 'messages.db');
    const cursorPath = join(hqStateRoot, 'msg', 'relay-cursor-kingdom-a.json');
    const hqTriggerLedger = triggerEventLedgerPath(hqStateRoot);
    const remoteTriggerLedger = triggerEventLedgerPath(join(dir, 'remote'));

    const remoteWriter = openMsgStore(remoteDbPath);
    const remoteReader = openMsgStoreReadOnly(remoteDbPath);
    const hqStore = openMsgStore(hqDbPath);
    const trigDb = openTriggerRegistry(hqStateRoot);

    const server = startMsgSseServer({
      store: remoteReader,
      token: 'relay-test-token',
      port: 0,
      pollMs: 15,
      triggerEventLedger: remoteTriggerLedger,
    });

    const relay = startSseMailRelay({
      sourceHost: 'kingdom-a',
      targetHost: 'hq',
      url: `http://127.0.0.1:${server.port}`,
      token: () => 'relay-test-token',
      toSeats: ['OP', 'TC'],
      target: msgStoreAsTargetPort(hqStore),
      sourceFallback: msgStoreAsRemotePort(remoteWriter),
      cursorPath,
      targetTriggerEventLedger: hqTriggerLedger,
      backoff: { initialMs: 50 },
      fallbackPollMs: 100,
    });

    try {
      // Register two condition triggers: one for event(msg.posted, from=TC) + mail-from:TC, one for from=DSP.
      const tcPred = buildMailRelayEventPredicate({ from: 'TC', to: 'OP', includeMailFromWatch: true });
      const dspPred = buildMailRelayEventPredicate({ from: 'DSP', to: 'OP' });
      registerTrigger(trigDb, makeEventTriggerDecl('mail-from-tc-wake', tcPred));
      registerTrigger(trigDb, makeEventTriggerDecl('mail-from-dsp-wake', dspPred));

      await waitUntil(() => relay.stats().connected && server.stats().eventSubscribers === 1);

      // 1. Live message from TC -> OP
      const m1 = remoteWriter.post({ from: 'TC', to: 'OP', kind: 'request', body: 'ready for release check' });
      // 2. Reply to m1 -> replyTo must map to HQ's relayed id
      const m2 = remoteWriter.post({ from: 'TC', to: 'OP', kind: 'report', replyTo: m1.id, body: 'follow-up receipt attached' });
      // 3. Loop message already carrying origin:hq:99 -> must be skipped
      remoteWriter.post({ from: 'OP', to: 'TC', body: '[@hq #99] echo from hq', refs: ['origin:hq:99'] });
      // 4. Unsubscribed seat (UX) -> filtered out at /events
      remoteWriter.post({ from: 'TC', to: 'UX', body: 'local only' });

      await waitUntil(() => relay.stats().relayed === 2 && relay.stats().skippedLoop === 1);

      const st = relay.stats();
      expect(st.mode).toBe('sse');
      expect(st.relayed).toBe(2);
      expect(st.skippedLoop).toBe(1);
      expect(st.skippedDuplicate).toBe(0);
      expect(st.failed).toBe(0);
      expect(typeof st.p95LatencyMs).toBe('number');
      // 0 <= p95LatencyMs < 30_000 ms (SCHEDULE-TIME-MAP.md §⑤: p95 <= 30s)
      expect(Math.floor((st.p95LatencyMs ?? -1) / 30_000)).toBe(0);

      const hqM1 = findRelayedMessageByOrigin(hqStore, 'kingdom-a', m1.id);
      const hqM2 = findRelayedMessageByOrigin(hqStore, 'kingdom-a', m2.id);
      expect(hqM1).not.toBeNull();
      expect(hqM2).not.toBeNull();
      expect(hqM1?.refs).toContain(`origin:kingdom-a:${m1.id}`);
      expect(hqM2?.replyTo).toBe(hqM1?.id);

      // Verify HQ trigger-events.jsonl emitted `msg.posted` and matches ONLY `mail-from-tc-wake` (not `mail-from-dsp-wake`).
      const hqEventLines = readFileSync(hqTriggerLedger, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);
      expect(hqEventLines.length).toBe(2);
      const expand = (s: string) => s.replaceAll('{stateRoot}', hqStateRoot);
      expect(triggersForEvent(listTriggers(trigDb), hqTriggerLedger, hqEventLines[0]!, expand)).toEqual(['mail-from-tc-wake']);

      const probes = {
        now: () => new Date(),
        readLines: (p: string) => readFileSync(p, 'utf8').trim().split('\n'),
        watch: async () => null,
      } as unknown as ConditionProbes;
      const evResult = await evaluatePredicate(tcPred, probes, { expand, sinceIso: '2026-01-01T00:00:00Z' });
      expect(evResult.met).toBe(true);
      // evaluatePredicate keys on the newest matching event row (edge-triggered)
      expect(evResult.key).toBe(`event:${hqTriggerLedger}#${String(hqEventLines[1]!.id)}`);

      // Verify remote post office also emitted `msg.posted` into its own trigger ledger.
      const remoteEventLines = readFileSync(remoteTriggerLedger, 'utf8').trim().split('\n');
      expect(remoteEventLines.length).toBe(4);
    } finally {
      await relay.stop();
      server.stop();
      trigDb.close();
      hqStore.close();
      remoteReader.close();
      remoteWriter.close();
    }
  });

  test('SSE auth/query failure paths, cursor persistence across restart, and target post failure fail-closed', async () => {
    const dir = makeTempDir('mail-relay-sse-fail-');
    const remoteDbPath = join(dir, 'remote', 'msg', 'messages.db');
    const hqDbPath = join(dir, 'hq', 'msg', 'messages.db');
    const cursorPath = join(dir, 'hq', 'msg', 'cursor.json');

    const remoteWriter = openMsgStore(remoteDbPath);
    const remoteReader = openMsgStoreReadOnly(remoteDbPath);
    const hqStore = openMsgStore(hqDbPath);

    const server = startMsgSseServer({ store: remoteReader, token: 'secret-token', port: 0, pollMs: 15 });
    try {
      // 1. Unauthorized /events returns 401
      const unauth = await fetch(`http://127.0.0.1:${server.port}/events`);
      expect(unauth.status).toBe(401);

      // 2. Malformed since cursor returns 400
      const badCursor = await fetch(`http://127.0.0.1:${server.port}/events?since=not-a-number`, {
        headers: { Authorization: 'Bearer secret-token' },
      });
      expect(badCursor.status).toBe(400);

      // 3. Target post failure keeps cursor un-advanced (at-least-once safe retry)
      let failOnce = true;
      const baseTarget = msgStoreAsTargetPort(hqStore);
      const flakyRelay = startSseMailRelay({
        sourceHost: 'kingdom-b',
        targetHost: 'hq',
        url: `http://127.0.0.1:${server.port}`,
        token: () => 'secret-token',
        toSeats: ['OP'],
        cursorPath,
        target: {
          findByOrigin: (h, id) => baseTarget.findByOrigin(h, id),
          post(env) {
            if (failOnce) {
              failOnce = false;
              throw new Error('simulated sqlite busy');
            }
            return baseTarget.post(env);
          },
        },
        backoff: { initialMs: 30 },
        fallbackPollMs: 50,
      });

      const m = remoteWriter.post({ from: 'RES', to: 'OP', body: 'retry-safe message' });
      await waitUntil(() => flakyRelay.stats().relayed === 1);
      expect(flakyRelay.stats().failed).toBe(1);
      expect(flakyRelay.stats().cursor).toBe(m.id);
      await flakyRelay.stop();

      // 4. Restarting relay from saved cursorPath skips already-relayed message (0 duplicates)
      const resumedRelay = startSseMailRelay({
        sourceHost: 'kingdom-b',
        targetHost: 'hq',
        url: `http://127.0.0.1:${server.port}`,
        token: () => 'secret-token',
        toSeats: ['OP'],
        cursorPath,
        target: baseTarget,
        backoff: { initialMs: 30 },
      });
      await waitUntil(() => resumedRelay.stats().connected);
      const mNext = remoteWriter.post({ from: 'RES', to: 'OP', body: 'post-restart message' });
      await waitUntil(() => resumedRelay.stats().relayed === 1);
      expect(resumedRelay.stats().cursor).toBe(mNext.id);
      expect(hqStore.list('OP', 0, 10, { includeAcked: true }).length).toBe(2);
      await resumedRelay.stop();
    } finally {
      server.stop();
      hqStore.close();
      remoteReader.close();
      remoteWriter.close();
    }
  });

  test('legacy poller and secondary post-office audits detect sub-minute/rc=1 pollers and duplicate postoffice PID, then pass once retired', () => {
    const beforePollers = auditLegacyMailPollers([
      { id: 'remote-inbox-relay', intervalSec: 60, lastRc: 0, active: true },
      { id: 'k-east-inbox-poll', intervalSec: 60, lastRc: 0, active: true },
      { id: 'askop-inbox', intervalSec: 60, lastRc: 1, active: true },
      { id: 'coord-inbox-tick', intervalSec: 300, lastRc: 1, active: true },
      { id: 'hq-to-remote-mail-relay', intervalSec: 120, lastRc: 0, active: false },
    ]);
    expect(beforePollers.ok).toBe(false);
    expect(beforePollers.subMinutePollers).toEqual(['remote-inbox-relay', 'k-east-inbox-poll', 'askop-inbox']);
    expect(beforePollers.failingPollers).toEqual(['askop-inbox', 'coord-inbox-tick']);

    const afterPollers = auditLegacyMailPollers([
      { id: 'remote-inbox-relay', intervalSec: 60, lastRc: 0, active: false },
      { id: 'askop-inbox', intervalSec: 60, lastRc: 1, active: false },
      { id: 'coord-inbox-tick', intervalSec: 300, lastRc: 1, active: false },
    ]);
    expect(afterPollers).toEqual({ ok: true, subMinutePollers: [], failingPollers: [] });

    const beforePo = auditDuplicatePostOffices([
      { host: 'hq-primary', pid: 1001, port: 8890, role: 'hq', alive: true, label: 'com.elanous.postoffice' },
      { host: 'retired-laptop', pid: 2224, port: 8890, role: 'retired', alive: true, label: 'com.elanous.postoffice' },
    ]);
    expect(beforePo.ok).toBe(false);
    expect(beforePo.hqActiveCount).toBe(1);
    expect(beforePo.duplicates.map((d) => `${d.host}:${d.pid}`)).toEqual(['retired-laptop:2224']);
    expect(beforePo.remediation[0]?.action).toBe('bootout com.elanous.postoffice (pid 2224) on retired-laptop');

    const afterPo = auditDuplicatePostOffices([
      { host: 'hq-primary', pid: 1001, port: 8890, role: 'hq', alive: true, label: 'com.elanous.postoffice' },
      { host: 'retired-laptop', pid: 2224, port: 8890, role: 'retired', alive: false, label: 'com.elanous.postoffice' },
    ]);
    expect(afterPo).toEqual({ ok: true, hqActiveCount: 1, duplicates: [], remediation: [] });

    expect(computeP95LatencyMs([])).toBeNull();
    expect(computeP95LatencyMs([10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120, 130, 140, 150, 160, 170, 180, 190, 200])).toBe(190);
  });
});
