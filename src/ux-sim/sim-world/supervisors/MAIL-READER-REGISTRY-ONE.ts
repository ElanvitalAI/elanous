// SIM-WORLD supervisors · MAIL-READER-REGISTRY-ONE (0.4.13 P0 · CEO 12-12 15:4x «메시지 노이즈가 섞이지 않도록 근본 구조 개선»).
// Proves the one reader registry at MsgStore.post() on a synthetic 24h ledger shaped like the 12-11→12 measurement:
//   C1  machine mail to the 13 reader-less addresses → 0 rows there · held rows = mails (nothing lost) · ≤ one digest line per
//       (owner · address · 30-min window)
//   C2  the literal sites read the registry — fed-analyst lists · ✋/wait copy rung · incident eln_op (land-steward policy)
//   C3  a reader-less machine sender's mail carries reply-owner · a turn reply / 🚨 / question reaches the owner as mail
//   E4  a live OPC tab (probe) gets its mail directly again
// No shadow mode — the store verdict is the live write path.
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { copyAddressFor, deliverableAddress, readReaderRegistry, readsMail, READER_DIGEST_REF, REPLY_OWNER_REF } from '../../../kit/mail-door/readers.js';
import { loadLists } from '../../../fed-analyst/live.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { isFirstClassMail } from '../../../kit/first-class-lane/index.js';
import { buildFederationLadder, sweepHandRaises } from '../../../msg/hand-raise-ladder.js';
import { postWaitCancel } from '../../../msg/msg-wait-contract.js';
import { loadIncidentPolicy, raise, tick } from '../../../kit/incident/index.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

interface Blackhole { to: string; n: number; from: string; door: string | null; kind: string }
interface Signal { from: string; to: string; kind: string; body: string; owner: string; priority?: number; door?: string }
const fixture = parse(readFileSync(new URL('../../worlds/packs/supervisors/MAIL-READER-REGISTRY-ONE.yaml', import.meta.url), 'utf8')).fixture as {
  start: string; hours: number; blackholes: Blackhole[]; signals: Signal[]; liveTab: string;
};
const MIN = 60_000; // not-policy: scenario clock unit
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });

function replay(ctx: SimWorldScenarioContext, name: string, live: (a: string) => boolean): { store: MsgStore; clock: { t: number }; machine: number } {
  const root = join(ctx.universeRoot, `mail-readers-${name}-${ctx.seed}`);
  rmSync(root, { recursive: true, force: true });   // a re-run of the same seed starts from an empty ledger (no mixing)
  mkdirSync(root, { recursive: true });
  const clock = { t: Date.parse(fixture.start) };
  const store = new MsgStore(join(root, 'messages.db'), { now: () => new Date(clock.t), readers: readReaderRegistry(), readerProbe: live, cosDoor: null, addressBook: null });
  // one merged 24h stream (seeded order inside the day) — each blackhole's mails spread evenly across the window
  const events: Array<{ at: number; b: Blackhole; i: number }> = [];
  const span = fixture.hours * 60 * MIN;
  for (const b of fixture.blackholes) for (let i = 0; i < b.n; i++) events.push({ at: Math.floor(((i + ctx.random()) / b.n) * span), b, i });
  events.sort((x, y) => x.at - y.at);
  for (const e of events) {
    clock.t = Date.parse(fixture.start) + e.at;
    store.post({ from: e.b.from, to: e.b.to, kind: e.b.kind, body: `[synthetic ${e.b.from} → ${e.b.to}] #${e.i}`, ...(e.b.door ? { door: e.b.door } : {}) });
  }
  return { store, clock, machine: events.length };
}

async function scene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const reg = readReaderRegistry();
  if (reg.problems.length) return fail('registry-problems', reg.problems);
  const addresses = fixture.blackholes.map((b) => b.to);
  for (const a of addresses) if (readsMail(reg, a, () => false)) return fail('not-in-registry', a);

  // ── C1: 24h replay, no live tab anywhere ──
  const { store, clock, machine } = replay(ctx, 'dead', () => false);
  const at = (a: string) => store.list(a, 0, 1000, { includeAcked: true }).length;
  const rowsThere = addresses.map((a) => [a, at(a)] as const).filter(([, n]) => n > 0);
  if (rowsThere.length) return fail('blackhole-rows', rowsThere);
  const held = (store.db.query('SELECT COUNT(*) AS n FROM msg_reader_held').get() as { n: number }).n;
  // first-class mail (kit/first-class-lane — e.g. kind alert) is never folded: it reaches the owner as real mail (forwarded-from)
  const urgent = fixture.blackholes.filter((b) => isFirstClassMail({ kind: b.kind })).reduce((s, b) => s + b.n, 0);
  const forwarded = (store.db.query(`SELECT COUNT(*) AS n FROM msg_messages WHERE refs_json LIKE '%"forwarded-from:%'`).get() as { n: number }).n;
  if (held + forwarded !== machine || forwarded !== urgent) return fail('held-lost', { held, forwarded, urgent, machine });
  const digests = store.db.query(`SELECT recipient, sender, COUNT(*) AS n, SUM(COALESCE(repeat_count, 1)) AS folded FROM msg_messages WHERE kind = 'digest' AND refs_json LIKE ? GROUP BY recipient, sender`)
    .all(`%${READER_DIGEST_REF}%`) as Array<{ recipient: string; sender: string; n: number; folded: number }>;
  const windows = Math.ceil((fixture.hours * 60 * MIN) / reg.digestWindowMs);
  const over = digests.filter((d) => d.n > windows);
  if (over.length) return fail('digest-flood', over);
  const totalDigest = digests.reduce((s, d) => s + d.n, 0);
  const folded = digests.reduce((s, d) => s + d.folded, 0);
  if (folded !== held) return fail('digest-count', { folded, expected: held });   // every held mail is in some owner digest line
  for (const d of digests) if (d.recipient !== deliverableAddress(d.sender, reg, () => false)) return fail('digest-owner', d);
  ctx.recorder.event('c1', { machine, held, digestRows: totalDigest, compression: Math.round((machine / Math.max(1, totalDigest)) * 10) / 10 });

  // ── C3: reply-owner on a reader-less machine sender's mail · signals reach the owner as mail ──
  const out = store.post({ from: 'LAND-GRAPH', to: 'HAND-04', kind: 'request', body: 'pregate red on #1', door: 'graph:land-graph' });
  if (!(out.refs ?? []).includes(`${REPLY_OWNER_REF}TRAIN-MANAGER`)) return fail('reply-owner', out.refs);
  for (const s of fixture.signals) {
    clock.t += MIN;
    const m = store.post({ from: s.from, to: s.to, kind: s.kind, body: s.body, ...(s.priority ? { priority: s.priority } : {}), ...(s.door ? { door: s.door } : {}) });
    if (m.id <= 0 || m.to !== s.owner || !(m.refs ?? []).includes(`forwarded-from:${s.to}`)) return fail('signal-lost', { s, m: { id: m.id, to: m.to, refs: m.refs } });
    // read back from the owner's box (the stored row, not the returned object)
    const stored = store.getMessage(m.id);
    if (!stored || stored.to !== s.owner || !stored.body.includes(s.body) || !(stored.refs ?? []).includes(`forwarded-from:${s.to}`)) return fail('signal-not-stored', { s, stored });
  }

  // ── E4: a live OPC tab reads its own mail ──
  const live = replay(ctx, 'live', (a) => a === fixture.liveTab);
  const opc = fixture.blackholes.find((b) => b.to === fixture.liveTab)!;
  if (live.store.list(fixture.liveTab, 0, 1000, { includeAcked: true }).length !== opc.n) return fail('live-tab', live.store.list(fixture.liveTab, 0, 1000, { includeAcked: true }).length);

  // ── C2: the literal sites read the registry ──
  const lists = loadLists();
  const exempt = lists.notDormant.filter((a) => !readsMail(reg, a, () => false));
  if (exempt.length) return fail('analyst-exempts-blackhole', exempt);
  const copy = copyAddressFor('CLAUDE-OP', 'HAND-04', reg);
  const opCopy = copyAddressFor('CLAUDE-OP', 'OP', reg);
  if (!readsMail(reg, copy) || !readsMail(reg, opCopy) || opCopy === 'OP') return fail('copy-rung', { copy, opCopy });
  // real call paths, not just the helper: the ✋ ladder's CEO-lane copy and the incident ladder's eln_op rung
  {
    const hand = store.post({ from: 'TC-H-CC-1', to: 'OP', kind: 'request', intent: 'decision', correlationId: 'blk-sim-1',
      body: '[✋ NEED HUMAN · TC-H-CC-1] 결정 필요', refs: ['block:blk-sim-1', 'seat:TC-H-CC-1', 'reason:HUMAN_DECISION'] });
    const ladder = buildFederationLadder({ spaces: [{ coordinator: 'TC', seats: ['TC', 'TC-H-CC-1'] }, { coordinator: 'OP', seats: ['OP'] }] });
    const at = Date.parse(hand.createdAt) + 10 * MIN;
    const acts = sweepHandRaises(store, { ladder, now: () => at, raiseDecision: () => undefined, log: () => undefined });
    const copy = acts.find((a) => a.msgId === hand.id && a.mailId);
    const row = copy?.mailId ? store.getMessage(copy.mailId) : null;
    if (!row || row.to !== copyAddressFor('CLAUDE-OP', 'OP', reg) || store.list('CLAUDE-OP', 0, 10, { includeAcked: true }).length) return fail('hand-copy-path', { acts, row: row ? { to: row.to } : null });
  }
  {
    const loaded = loadIncidentPolicy();
    if (!loaded.policy) return fail('incident-policy', loaded.error);
    const policy = { ...loaded.policy, elnOp: 'CLAUDE-OP' };   // the reader-less rung a policy may still write (land-steward did)
    const sent: Array<{ to: string; role: string; id: number }> = [];
    // the notice goes through the real write path (like the live io): the store decides where it lands
    const io = { stateRoot: join(ctx.universeRoot, `incident-${ctx.seed}`), policy, notify: (n: { kind: string; to: string; role: string; body: string; key: string; threadRef: string }) => {
      if (n.kind !== 'mail') { sent.push({ to: n.to, role: n.role, id: -1 }); return; }
      const m = store.post({ from: 'TRAIN-MANAGER', to: n.to, kind: 'request', body: n.body, refs: [n.threadRef], door: 'graph:land-graph' });
      sent.push({ to: n.to, role: n.role, id: m.id });
    } };
    rmSync(io.stateRoot, { recursive: true, force: true });
    mkdirSync(io.stateRoot, { recursive: true });
    let t = Date.parse(fixture.start);
    raise(io as never, { key: `sim-reader-rung:${ctx.seed}`, owner: 'HAND-04', coordinator: 'TC', severity: 'P0', detail: 'reader registry rung', by: 'sim' }, new Date(t));
    for (let k = 0; k < 6; k++) { t += 16 * MIN; tick(io as never, new Date(t)); }
    const rung = sent.find((n) => n.role === 'eln_op');
    const row = rung && rung.id > 0 ? store.getMessage(rung.id) : null;
    if (!rung || rung.to !== deliverableAddress('CLAUDE-OP', reg) || sent.some((n) => n.to === 'CLAUDE-OP') || !row || row.to !== rung.to
      || store.list('CLAUDE-OP', 0, 10, { includeAcked: true }).length) return fail('incident-eln-op-path', { sent, row: row ? { to: row.to } : null });
  }
  {
    // the wait contract's coordinator copy (parent = CEO): from a seat → OP · from OP itself → the HQ next rung — read back from the boxes
    for (const asker of ['MK', 'OP']) {
      const q = store.post({ from: asker, to: 'UX', kind: 'question', body: `wait copy ${asker}` });
      const r = postWaitCancel(store, { messageId: q.id, asker, counterpart: 'UX' }, 30 * MIN, { parentOf: () => 'CEO', log: () => undefined });
      const row = r.coordinatorMailId ? store.getMessage(r.coordinatorMailId) : null;
      const want = copyAddressFor('CLAUDE-OP', asker, reg);
      if (!row || row.to !== want || !readsMail(reg, want)) return fail('wait-copy-path', { asker, r, row: row ? { to: row.to } : null, want });
    }
    if (store.list('CLAUDE-OP', 0, 10, { includeAcked: true }).length) return fail('wait-copy-blackhole', 'CLAUDE-OP got mail');
  }
  const land = parse(readFileSync(new URL('../../../../graphs/loop-agents/land-steward/policies.yaml', import.meta.url), 'utf8')) as { incident?: { eln_op?: string } };
  const elnOp = land.incident?.eln_op ?? '';
  if (!elnOp || !readsMail(reg, deliverableAddress(elnOp, reg))) return fail('eln-op-rung', elnOp);
  ctx.recorder.event('c2', { copy, opCopy, elnOp, notDormant: lists.notDormant });
  store.close(); live.store.close();
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIL-READER-REGISTRY-ONE',
  title: 'One reader registry at every door: reader-less addresses get 0 rows, owners get held rows ⊕ digests, signals arrive',
  run: scene,
}];
