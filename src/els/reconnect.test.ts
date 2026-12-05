// ELS-CLIENT-RECONNECT-ON-SERVER-RESTART — the retry schedule, the give-up window and the typed-key hold (graphs/policies/els-reconnect.yaml).
import { expect, test } from 'bun:test';
import { isRestartAnnounced, isServerAway } from './attach-client.js';
import { createInputHold, createReconnectGate, giveUpMessage, loadReconnectPolicy, parseReconnectPolicy, type ReconnectPolicy } from './reconnect.js';

const POLICY: ReconnectPolicy = { backoffInitialMs: 250, backoffFactor: 2, backoffMaxMs: 5_000, giveUpAfterMs: 600_000, inputHoldMaxBytes: 16 };

test('the shipped YAML pack loads, and every number comes from it', () => {
  // 출처: graphs/policies/els-reconnect.yaml — the literal values of the shipped pack (a change there is a change here).
  expect(loadReconnectPolicy()).toEqual({ backoffInitialMs: 250, backoffFactor: 2, backoffMaxMs: 5_000, giveUpAfterMs: 600_000, inputHoldMaxBytes: 65_536 });
});

test('a malformed pack throws naming the field — no silent default', () => {
  expect(() => parseReconnectPolicy('version: 2\nreconnect: {}\n')).toThrow('version must be 1');
  expect(() => parseReconnectPolicy('version: 1\nreconnect:\n  backoff_initial_ms: 250\n  backoff_factor: 2\n  backoff_max_ms: 5000\n  give_up_after_ms: 0\n  input_hold_max_bytes: 10\n')).toThrow('reconnect.give_up_after_ms');
  expect(() => parseReconnectPolicy('version: 1\nreconnect:\n  backoff_initial_ms: 900\n  backoff_factor: 2\n  backoff_max_ms: 500\n  give_up_after_ms: 1000\n  input_hold_max_bytes: 10\n')).toThrow('backoff_max_ms');
});

test('the socket errno of a killed server is «server away», a refusal or an exited pane is not', () => {
  expect(isServerAway('els: read ECONNRESET')).toBe(true);           // the 12-05 kick-out line, verbatim
  expect(isServerAway('els: write EPIPE')).toBe(true);
  expect(isServerAway('els: connect ENOENT /home/u/.elanous/els/els.sock')).toBe(true);
  expect(isServerAway('els: connect ECONNREFUSED /home/u/.elanous/els/els.sock')).toBe(true);
  expect(isServerAway('the server is stopping')).toBe(true);
  expect(isServerAway('pane exited')).toBe(false);
  expect(isServerAway('els: attach refused — outsider')).toBe(false);
  expect(isServerAway('els: no such pane p9')).toBe(false);
  expect(isRestartAnnounced('the server is stopping')).toBe(true);
  expect(isRestartAnnounced('els: read ECONNRESET')).toBe(false);
});

test('backoff grows by the factor up to the cap; a restart announcement allows the first try at once (only the first); back() starts afresh', () => {
  let now = 1_000;
  const gate = createReconnectGate(POLICY, () => now);
  expect(gate.isAway()).toBe(false);
  expect(gate.due()).toBe(true);
  const waits: number[] = [];
  for (let i = 0; i < 7; i++) { gate.away('els: read ECONNRESET'); waits.push(gate.waitMs()); now += gate.waitMs(); }
  expect(waits).toEqual([250, 500, 1_000, 2_000, 4_000, 5_000, 5_000]);
  gate.back();
  gate.away('the server is stopping'); gate.restartAnnounced();
  expect(gate.due()).toBe(true);                                    // the first try of the spell: at once
  gate.away('the server is stopping'); gate.restartAnnounced();
  expect(gate.waitMs()).toBe(500);                                  // met the stopping server again: the backoff holds
  gate.back();
  gate.away('els: read ECONNRESET');
  expect(gate.waitMs()).toBe(250);
});

test('the give-up window counts from the FIRST failure of the spell, and the message says what to do', () => {
  let now = 0;
  const gate = createReconnectGate(POLICY, () => now);
  gate.away('els: read ECONNRESET');
  now = POLICY.giveUpAfterMs - 1; gate.away('els: connect ENOENT x');
  expect(gate.expired()).toBe(false);
  now = POLICY.giveUpAfterMs; gate.away('els: connect ENOENT x');
  expect(gate.expired()).toBe(true);
  const line = giveUpMessage(POLICY, gate.lastReason());
  expect(line).toContain('did not come back within 10 min');
  expect(line).toContain('connect ENOENT');
  expect(line).toContain('els serve');
});

test('typed keys are held in order and handed out once; beyond the cap the oldest bytes go and the drop is counted', () => {
  const hold = createInputHold(POLICY.inputHoldMaxBytes);
  hold.push('echo '); hold.push('hi\r');
  expect(hold.drain()).toBe('echo hi\r');
  expect(hold.drain()).toBe('');
  hold.push('0123456789'); hold.push('abcdefghij');
  expect(hold.dropped()).toBe(4);
  expect(hold.drain()).toBe('456789abcdefghij');
  hold.push('가나다라마바');                                          // 18 bytes of 3-byte characters: whole characters drop
  expect(hold.drain()).toBe('나다라마바');
});
