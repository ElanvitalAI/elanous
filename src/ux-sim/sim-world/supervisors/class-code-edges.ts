// supervisors/CLASS-CODE-EDGES — an instructor's special code, every edge a student meets, through the real relay (in process) and
// the very client calls the desktop and `eln grant` make (previewCode → redeemCode → seatBadge · releaseSeat). Synthetic provider.
// Edges (12-12 multi-client onboarding run): bare code · typo · not a code · link form = bare form · seats full (3rd refused) ·
// the same device again while the code is full (CLASS-CODE-EDGES-1212 fix: its own seat, not «every seat taken») · a spent seat
// typed again (its share used, not «taken») · a seat given back reused by another device · relay down · offline · the class day
// ends · the instructor withdraws at once (badge says withdrawn, never money left · a new redeem refused).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { heldSeat, previewCode, readSeats, redeemCode, releaseSeat, seatBadge, untilLocal } from '../../../kit/compute-grant/client.js';
import type { LlmKeysClient, ProviderKeyInfo } from '../../../kit/compute-grant/llm-keys.js';
import { loadGrantPolicy } from '../../../kit/compute-grant/policy.js';
import { makeGrantRelay } from '../../../kit/compute-grant/relay.js';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const ID = 'CLASS-CODE-EDGES';
const RELAY = 'http://relay.test';

async function run({ recorder }: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = mkdtempSync(join(tmpdir(), 'class-code-edges-'));
  let clock = Date.parse('2027-01-04T00:30:00.000Z'); // class day, 09:30 KST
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
  const relay = makeGrantRelay({ store, policy: () => policy, adapters: {}, keyFor: async () => null, peer: () => peer, record: () => {}, llmKeysFor: async () => client });
  let relayUp = true;
  let peer = 'sim-peer'; // each student PC is its own caller (the relay limits wrong-code guesses per caller)
  const fetchRelay = async (url: string, init?: RequestInit) => {
    if (!url.startsWith(RELAY)) throw new TypeError('fetch failed: getaddrinfo ENOTFOUND'); // offline / a wrong address
    if (!relayUp) throw new TypeError('fetch failed: ECONNREFUSED');
    return relay.handle(new Request(url, init));
  };
  const seats = (device: string) => join(root, device, 'seats.json');
  // the desktop / CLI order: preview (with this device's seat file) → redeem with the same relay
  const enter = async (device: string, input: string, relay: string | null = RELAY) => {
    peer = `sim-peer-${device}`;
    const p = await previewCode(input, { relay, fetch: fetchRelay, seatsPath: seats(device) });
    if (!p.ok) return { ok: false as const, message: p.message };
    const r = await redeemCode(input, { relay: p.relay, install: `sim-install-${device}`, name: device, seatsPath: seats(device), fetch: fetchRelay, onLlm: async () => ({ ok: true }) });
    return r.ok ? { ok: true as const, seat: r.seat, held: !!(p as { held?: boolean }).held } : { ok: false as const, message: r.message };
  };
  const fail = (reason: string, evidence: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: JSON.stringify(evidence) });
  try {
    const grant = store.createGrant({ label: 'Sim class', provider, secretRef: spec.managementSecret, budgetMicros: 600000, perSeatMicros: 200000, expiresAt: '2027-01-04T08:59:59.000Z', allow: ['llm-key'], runsPerHour: 0, concurrent: 0 });
    const code = store.share(grant.id, 2, null).code;
    const typo = code.slice(0, -1) + (code.endsWith('A') ? 'B' : 'A');

    // 1 · bare code · typo · not a code · link form
    const a = await enter('pc-a', code);
    const typoed = await enter('pc-x', typo);
    const junk = await enter('pc-x', 'hello');
    const b = await enter('pc-b', `${RELAY}/g/${code}`, null); // the link carries its relay; no default needed
    const basics = { bare: a.ok, typo: typoed.ok ? 'accepted' : typoed.message, junk: junk.ok ? 'accepted' : junk.message, link: b.ok };
    if (!a.ok || !b.ok || typoed.ok || typoed.message !== 'This code is not valid.' || junk.ok || junk.message !== 'Invalid code.') return fail('basics', basics);
    recorder.event('bare-typo-link', basics);

    // 2 · seats full → a third device refused · the same device again (restart, wizard re-run) gets its own seat back
    const c = await enter('pc-c', code);
    const again = await enter('pc-a', code);
    const full = { third: c.ok ? 'accepted' : c.message, again: again.ok ? { sameSeat: again.seat === (a as { seat: string }).seat, held: again.held } : again.message, seatFiles: readSeats(seats('pc-a')).length };
    if (c.ok || c.message !== 'Every seat on this code is taken.' || !again.ok || again.seat !== (a as { seat: string }).seat || !again.held || full.seatFiles !== 1) return fail('seats-full', full);
    const elsewhere = await previewCode(code, { relay: 'http://other-relay.test', fetch: async () => new Response(JSON.stringify({ error: { code: 'seats-full', message: 'Every seat on this code is taken.' } }), { status: 409 }), seatsPath: seats('pc-a') });
    if (elsewhere.ok) return fail('held-other-relay', { elsewhere });
    recorder.event('seats-full-same-device', full);

    // 3 · a seat whose share is spent, typed again on its device → «used your share», not «taken»
    const live = store.keys(grant.id, { seatId: (b as { seat: string }).seat, live: true });
    for (const k of live) { const info = keys.find((x) => x.hash === k.provider_hash); if (info) info.usageUsd = info.limitUsd ?? 0; store.keyUsage(k.id, k.limit_micros); }
    const spent = await enter('pc-b', code);
    if (spent.ok || spent.message !== 'You have used your share of this credit.') return fail('spent-seat', { spent });
    recorder.event('spent-seat-again', { message: spent.message });

    // 4 · a seat given back is reused by another device
    const aSeat = readSeats(seats('pc-a'))[0]!;
    const back = await releaseSeat(aSeat, seats('pc-a'), fetchRelay);
    const reuse = await enter('pc-c', code);
    if (!back.ok || !reuse.ok) return fail('release-reuse', { back, reuse });
    recorder.event('released-seat-reused', { released: back.ok, reused: reuse.ok });

    // 5 · relay down · offline (name does not resolve) — one plain line, nothing kept
    relayUp = false;
    const down = await enter('pc-d', code);
    relayUp = true;
    const offline = await enter('pc-d', code, 'https://grant.invalid');
    if (down.ok || offline.ok || down.message !== 'Could not reach the person who shared this credit.' || offline.message !== down.message || readSeats(seats('pc-d')).length) return fail('unreachable', { down, offline });
    recorder.event('relay-down-offline', { down: down.message, offline: offline.message });

    // 6 · the instructor withdraws at once → the student's badge says withdrawn (never money left) · a new redeem refused
    const cSeat = readSeats(seats('pc-c'))[0]!;
    const before = await seatBadge(cSeat, fetchRelay, now);
    store.revokeGrant(grant.id);
    const after = await seatBadge(cSeat, fetchRelay, now);
    const late = await enter('pc-e', code);
    const withdrawn = { before: before.ok ? before.badge.left : before.code, after: after.ok ? { left: after.badge.left, ended: (after.badge as { ended?: string }).ended } : after.code, late: late.ok ? 'accepted' : late.message };
    if (!before.ok || before.badge.left === '$0.00' || !after.ok || after.badge.left !== '$0.00' || (after.badge as { ended?: string }).ended !== 'withdrawn' || late.ok || late.message !== 'This credit was withdrawn by the person who shared it.') return fail('withdrawn', withdrawn);
    // the real tree CLI: `eln grant me` on this seat (test universe · a served relay) says withdrawn and $0.00 left
    const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: (req) => relay.handle(req) });
    let cliOut = '';
    try {
      const cliRoot = join(root, 'cli');
      mkdirSync(join(cliRoot, 'compute-grant'), { recursive: true });
      writeFileSync(join(cliRoot, 'compute-grant', 'seats.json'), JSON.stringify({ seats: [{ ...cSeat, relay: server.url.origin }], pending: [] }), { mode: 0o600 });
      const me = await simCli(['--config-dir', cliRoot, 'grant', 'me'], { mode: 'spawn' as const, stateRoot: cliRoot, configRoot: cliRoot, allowPaths: [['grant', 'me']], env: { HOME: cliRoot } });
      cliOut = me.stdout.trim();
    } finally { server.stop(true); }
    if (!cliOut.includes('$0.00 left') || !cliOut.includes('withdrawn by the person who shared it') || !cliOut.includes('eln grant release')) return fail('cli-me-withdrawn', { cliOut });
    recorder.event('instructor-withdraws', { ...withdrawn, cli: cliOut });

    // 7 · the class day ends → a new device refused · a held seat's badge says ended · «until» read in the device's own zone
    const day = store.createGrant({ label: 'Sim class 2', provider, secretRef: spec.managementSecret, budgetMicros: 400000, perSeatMicros: 200000, expiresAt: '2027-01-04T17:06:00.000Z', allow: ['llm-key'], runsPerHour: 0, concurrent: 0 });
    const dayCode = store.share(day.id, 2, null).code;
    const held = await enter('pc-f', dayCode);
    clock = Date.parse('2027-01-04T17:10:00.000Z');
    const ended = await enter('pc-g', dayCode);
    const fSeat = readSeats(seats('pc-f'))[0]!;
    const endedBadge = await seatBadge(fSeat, fetchRelay, now);
    const kst = untilLocal(day.expires_at, 'Asia/Seoul');
    const expiry = { held: held.ok, late: ended.ok ? 'accepted' : ended.message, badge: endedBadge.ok ? (endedBadge.badge as { ended?: string }).ended : endedBadge.code, kst, kept: !!heldSeat(seats('pc-f'), dayCode) };
    if (!held.ok || ended.ok || ended.message !== 'This credit has expired.' || !endedBadge.ok || expiry.badge !== 'expired' || kst !== '2027-01-05 02:06 GMT+9') return fail('expired', expiry);
    recorder.event('class-day-ends', expiry);

    // 8 · the real tree CLI end to end (real clock · served relay): `grant redeem` answered «y» on its prompt exits by itself ·
    //     the class ends a few seconds later · `grant me` says ended with $0.00 left (review r2)
    const realStore = new GrantStore(':memory:');
    const realRelay = makeGrantRelay({ store: realStore, policy: () => policy, adapters: {}, keyFor: async () => null, peer: () => 'sim-peer-cli', record: () => {}, llmKeysFor: async () => client });
    const served = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: (req) => realRelay.handle(req) });
    try {
      const soon = realStore.createGrant({ label: 'Sim class 3', provider, secretRef: spec.managementSecret, budgetMicros: 200000, perSeatMicros: 200000, expiresAt: new Date(Date.now() + 6000).toISOString(), allow: ['llm-key'], runsPerHour: 0, concurrent: 0 });
      const soonCode = realStore.share(soon.id, 1, null).code;
      const cliRoot = join(root, 'cli-end');
      mkdirSync(join(cliRoot, 'codex'), { recursive: true }); // Codex is installed on this PC (its home exists)
      const opts = { mode: 'spawn' as const, stateRoot: cliRoot, configRoot: cliRoot, env: { HOME: cliRoot, CODEX_HOME: join(cliRoot, 'codex') } };
      // stdin closed with no answer (a script, a pipe) → «not accepted», exit 0, no seat — never waits forever
      const closed = await simCli(['--config-dir', cliRoot, 'grant', 'redeem', soonCode, '--relay', served.url.origin], { ...opts, allowPaths: [['grant', 'redeem']], stdinText: '', timeoutMs: 30000 });
      if (closed.exitCode !== 0 || !closed.stdout.includes('not accepted') || realStore.seats(soon.id).length !== 0) return fail('cli-stdin-eof', { exit: closed.exitCode, out: closed.stdout.slice(-200) });
      const asked = await simCli(['--config-dir', cliRoot, 'grant', 'redeem', soonCode, '--relay', served.url.origin], { ...opts, allowPaths: [['grant', 'redeem']], stdinText: 'y\n', timeoutMs: 30000 });
      await Bun.sleep(Math.max(0, Date.parse(soon.expires_at) - Date.now() + 500));
      const me = await simCli(['--config-dir', cliRoot, 'grant', 'me'], { ...opts, allowPaths: [['grant', 'me']], timeoutMs: 30000 });
      const cli = { eofExit: closed.exitCode, err: asked.stderr.slice(-300), redeemExit: asked.exitCode, accepted: asked.stdout.includes('Accepted'), me: me.stdout.trim() };
      if (asked.exitCode !== 0 || !cli.accepted || !cli.me.includes('$0.00 left') || !cli.me.includes(' ended ') || !cli.me.includes('eln grant release')) return fail('cli-end-to-end', cli);
      recorder.event('cli-prompt-and-ended', cli);
    } finally { served.stop(true); realStore.close(); }
    return { ok: true };
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: ID, title: 'Instructor special code — every edge a student meets', run }];
