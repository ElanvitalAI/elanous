// supervisors/CLASS-CREDIT-ENDED — CLASS-RELAY-REVOKE-FEEDBACK: after the instructor withdraws, the class day ends or a seat's
// share is used up, the student's next failed chat turn reads one plain sentence (no provider words · no key · no link) and the
// seat that ended is cleared from the device (record gone → the AI hub's «✓ via code» row goes too). A seat still running,
// or a relay that cannot be reached, is left as it is. In-process relay · synthetic provider · the real client calls.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { classEndedNotice, classLocale, looksLikeCreditRefusal, settleEndedClassSeats } from '../../../kit/compute-grant/class-ended.js';
import { readSeats, redeemCode, releaseSeat } from '../../../kit/compute-grant/client.js';
import type { LlmKeysClient, ProviderKeyInfo } from '../../../kit/compute-grant/llm-keys.js';
import { loadGrantPolicy } from '../../../kit/compute-grant/policy.js';
import { makeGrantRelay } from '../../../kit/compute-grant/relay.js';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const RELAY = 'http://relay.test';

async function run({ recorder }: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = mkdtempSync(join(tmpdir(), 'class-credit-ended-'));
  let clock = Date.parse('2027-01-04T00:30:00.000Z');
  const now = () => new Date(clock);
  const store = new GrantStore(':memory:', now);
  const policy = loadGrantPolicy();
  const provider = Object.keys(policy.llmKeys).find((p) => policy.llmKeys[p]!.delivery !== 'relay')!;
  const spec = policy.llmKeys[provider]!;
  const keys: ProviderKeyInfo[] = [];
  const client: LlmKeysClient = {
    async create(k) { const hash = `sim-key-${keys.length}`; keys.push({ hash, name: k.name, disabled: false, limitUsd: k.limitUsd, usageUsd: 0, expiresAt: k.expiresAt }); return { hash, key: `sim-secret-${hash}` }; },
    async list() { return keys; },
    async get(hash) { return keys.find((k) => k.hash === hash) ?? null; },
    async disable(hash) { const key = keys.find((k) => k.hash === hash); if (key) key.disabled = true; },
    async enable(hash) { const key = keys.find((k) => k.hash === hash); if (key) key.disabled = false; },
  };
  let peer = 'p';
  const relay = makeGrantRelay({ store, policy: () => policy, adapters: {}, keyFor: async () => null, peer: () => peer, record: () => {}, llmKeysFor: async () => client });
  let relayUp = true;
  const fetchRelay = async (url: string, init?: RequestInit) => {
    if (!relayUp) throw new TypeError('fetch failed: ECONNREFUSED');
    return relay.handle(new Request(url, init));
  };
  const seats = (device: string) => join(root, device, 'seats.json');
  const take = async (device: string, code: string) => {
    peer = `peer-${device}`;
    const r = await redeemCode(code, { relay: RELAY, install: `sim-install-${device}`, name: device, seatsPath: seats(device), fetch: fetchRelay, onLlm: async () => ({ ok: true }) });
    if (!r.ok) throw new Error(`${device}: ${r.message}`);
  };
  // the device's own clean-up door, as the daemon wires it (the seat record leaves this device; the relay frees the seat)
  const settle = (device: string) => settleEndedClassSeats({ seatsPath: seats(device), fetch: fetchRelay, now,
    release: async (grant, f) => { const s = readSeats(seats(device)).find((x) => x.grant === grant); return !!s && (await releaseSeat(s, seats(device), f)).ok; } });
  const fail = (reason: string, evidence: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: JSON.stringify(evidence) });
  try {
    const mk = (label: string, expiresAt: string) => {
      const g = store.createGrant({ label, provider, secretRef: spec.managementSecret, budgetMicros: 400000, perSeatMicros: 200000, expiresAt, allow: ['llm-key'], runsPerHour: 0, concurrent: 0 });
      return { g, code: store.share(g.id, 2, null).code };
    };
    const a = mk('Class A', '2027-01-04T08:59:59.000Z');
    const b = mk('Class B', '2027-01-04T01:00:00.000Z');
    const c = mk('Class C', '2027-01-04T08:59:59.000Z');
    await take('pc-withdrawn', a.code); await take('pc-running', a.code);
    await take('pc-expired', b.code);
    await take('pc-spent', c.code); await take('pc-offline', c.code);

    // 1 · the real refusals students' turns ended on (12-12 run) are recognized · ordinary failures are not
    const seen = ['Internal error · openrouter HTTP 401 · 공급자 오류', '401 User not found.', '403 Key limit exceeded (total limit). Manage it using https://openrouter.ai/workspaces/default/keys/x', 'auth_rejected'];
    const ordinary = ['empty response', 'openrouter HTTP 503 · 공급자 혼잡', 'StreamTotalTimeoutError'];
    if (!seen.every(looksLikeCreditRefusal) || ordinary.some(looksLikeCreditRefusal)) return fail('refusal-shapes', { seen: seen.map(looksLikeCreditRefusal), ordinary: ordinary.map(looksLikeCreditRefusal) });
    recorder.event('refusal-shapes', { seen: seen.length, ordinary: ordinary.length });

    // 2 · the instructor withdraws class A → that device is cleared with «withdrawn»; the other A device too; nothing before
    const quiet = await settle('pc-running');
    if (quiet.length || readSeats(seats('pc-running')).length !== 1) return fail('running-kept', { quiet });
    store.revokeGrant(a.g.id);
    // an unrelated provider's refusal (a person's own Anthropic key) next to the ended class seat → that seat is not asked
    const other = await settleEndedClassSeats({ seatsPath: seats('pc-withdrawn'), fetch: fetchRelay, now, failure: 'anthropic HTTP 401 invalid x-api-key', release: async () => true });
    if (other.length || readSeats(seats('pc-withdrawn')).length !== 1) return fail('other-provider', { other });
    const w = await settle('pc-withdrawn');
    if (w.length !== 1 || w[0]!.ended !== 'withdrawn' || !w[0]!.cleared || readSeats(seats('pc-withdrawn')).length !== 0) return fail('withdrawn', { w, left: readSeats(seats('pc-withdrawn')).length });
    recorder.event('instructor-withdraws', { ended: w[0]!.ended, cleared: w[0]!.cleared, seatFile: 0 });

    // 3 · the class day ends → «expired» · cleared
    clock = Date.parse('2027-01-04T01:05:00.000Z');
    const e = await settle('pc-expired');
    if (e.length !== 1 || e[0]!.ended !== 'expired' || readSeats(seats('pc-expired')).length !== 0) return fail('expired', { e });
    recorder.event('class-day-ends', { ended: e[0]!.ended });

    // 4 · a seat's share used up → «spent» · cleared · the relay down → nothing touched
    for (const k of store.keys(c.g.id, { live: true })) { const info = keys.find((x) => x.hash === k.provider_hash); if (info) info.usageUsd = info.limitUsd ?? 0; store.keyUsage(k.id, k.limit_micros); }
    relayUp = false;
    const off = await settle('pc-offline');
    relayUp = true;
    if (off.length || readSeats(seats('pc-offline')).length !== 1) return fail('offline-kept', { off });
    const s = await settle('pc-spent');
    if (s.length !== 1 || s[0]!.ended !== 'spent' || readSeats(seats('pc-spent')).length !== 0) return fail('spent', { s });
    recorder.event('share-used-up', { ended: s[0]!.ended, offlineKept: true });

    // 5 · what the student reads: one sentence per case, both languages — no provider words, no status code, no link, no key
    const notices = (['en', 'ko'] as const).flatMap((l) => (['withdrawn', 'expired', 'spent'] as const).map((k) => classEndedNotice(l, k, 'Class A')));
    const leak = notices.filter((n) => /openrouter|HTTP|\b40[0-9]\b|https?:|sk-|User not found|Key limit/i.test(n));
    if (leak.length || classLocale('ko-KR,ko;q=0.9') !== 'ko' || classLocale('en-US') !== 'en' || classLocale('ko_KR.UTF-8') !== 'ko' || classLocale('kor') !== 'en' || classLocale(null) !== 'en' || !notices[3]!.startsWith('강사가 이 수업 세션을 종료했습니다')) return fail('notice', { leak, ko: notices[3] });
    // a clean-up that failed never claims the device was cleared · a class label carrying a link shows no link
    const kept = classEndedNotice('en', 'withdrawn', 'Class A', false);
    const linked = classEndedNotice('en', 'withdrawn', 'Class https://evil.example/x 401 A');
    if (/removed from this device/.test(kept) || !/remove the old one there/.test(kept) || /https?:|evil/.test(linked)) return fail('notice-honest', { kept, linked });
    recorder.event('plain-notice', { en: notices[0], ko: notices[3], kept });
    return { ok: true };
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'CLASS-CREDIT-ENDED', title: 'A class key that ended → one plain sentence and a clean device', run }];
