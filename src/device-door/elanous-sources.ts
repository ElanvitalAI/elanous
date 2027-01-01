import { aloneSources } from './alone.js';
import { isTakenDown, takeDown } from './taken-down.js';
import { POSTERS_FAILED } from '../exec-requests/guest-posters.js';
// The door's view of a real Elanous: the same readers and the same answers as the phone app has, no second way of starting or deciding anything.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { NOTHING_OFFERED } from '../exec-requests/guest-graphs.js';
import { madeBy, type ExecRequestRunner } from '../exec-requests/runner.js';
import { notYet, readCanDo } from './can-do.js';
import { GUEST_BUSY, guestTimeoutRecorded } from './patience.js';
import { guestHelper } from './guest-helper.js';
import { plainTitle } from './plain-title.js';
import { GUEST_DEEDS, onTheWall, type OnTheWall } from '../exec-requests/on-the-wall.js';
import { decideGraphApproval } from '../graph-runner/runner.js';
import type { DecisionLedger } from '../decisions/decision-ledger.js';
import { handleDecisions } from '../nexus/api/decisions-route.js';
import { approvalsOf, handleGraphApprovals } from '../nexus/api/graph-approvals.js';
import { answerHeld } from '../exec-requests/guest-prepared.js';
import { plainWhy } from '../exec-requests/ask-model.js';
import { internet } from '../exec-requests/internet.js';
import { sendPushToAll } from '../web-push/sender.js';
import { debug } from '../debug/log.js';
import type { DoorSources } from './door.js';
import type { RawAsk, RawWork } from './what-it-sees.js';

interface GraphRow { graphId: string; runId: string; nodeId: string; message: string; since: string; irreversible: boolean; choices?: unknown[] }
interface DecisionRow { id: string; title: string; situation: string; category: string; irreversible: boolean; options: { id: string; label: string }[]; recommendation?: { option?: string } }
const BOOK = 'book:', HELD_LONG_MS = 3 * 60_000; // not-policy: a guest does not wait for a yes that nobody remembers
const RECENT = 12; // not-policy: how many requests one screen follows
const at = 'http://elanous.local';
const post = (path: string, body: unknown): Request => new Request(at + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

/** What the asking run itself made last. Not the summary of the request: with several workers that can be another one's text. */
export function draftOf(root: string, q: Pick<GraphRow, 'graphId' | 'runId'>): string | undefined {
  try {
    const path = join(root, 'graph-runs', q.graphId, `${q.runId}.json`); // both names were read from that very folder
    for (const node of ((JSON.parse(readFileSync(path, 'utf8')) as { nodes?: { output?: unknown }[] }).nodes ?? []).reverse()) {
      const made = madeBy(node.output), text = [made?.markdown, made?.text, made?.summary].find((v): v is string => typeof v === 'string' && v.trim() !== '');
      if (text) return text;
    }
  } catch { /* a run without a readable state has nothing to show; its question still stands */ }
  return undefined;
}

/** A person was shown this run's name and what it made, and said yes; nothing was written after that. With guests this is the one way an ordinary job gets onto a screen. */
function saidYes(root: string, s: { readonly graphId: string; readonly runId: string }): boolean {
  if (!s.runId) return false;
  try {
    const nodes = (JSON.parse(readFileSync(join(root, 'graph-runs', s.graphId, `${s.runId}.json`), 'utf8')) as { nodes?: { kind?: string; output?: unknown; decidedBy?: unknown }[] }).nodes ?? [];
    const yes = nodes.map((n) => n.kind === 'hitl' && !!n.decidedBy && madeBy(n.output)?.outcome === 'approved').lastIndexOf(true);
    return yes >= 0 && !nodes.slice(yes + 1).some((n) => n.kind !== 'hitl' && n.output);
  } catch { return false; } // a run that cannot be read has been read by nobody
}

/** What a room of guests sees of a sentence that nobody has read yet. */
const UNREAD: OnTheWall = { text: '한마디', said: '한마디', step: '맡은 일' };

export function createElanousSources(o: { readonly runner: Pick<ExecRequestRunner, 'submit' | 'get' | 'store'> & Partial<Pick<ExecRequestRunner, 'written' | 'stopDevice'>>; readonly ledger: DecisionLedger; /** Of a trial; absent: this instance's own. */ readonly root?: string; readonly configDir?: string; /** The list of all waiting runs; a test gives one that has not looked again. */ readonly approvals?: typeof handleGraphApprovals; readonly internet?: { readonly away: () => boolean; readonly isAway?: () => Promise<boolean> }; /** The outside push service; normally the owner's registered phones. */ readonly sendPush?: typeof sendPushToAll }): DoorSources {
  const root = o.root ?? effectiveInstanceRoot(), helper = guestHelper(root, o.configDir ?? root);
  const net = o.internet ?? internet;
  const place = { ...(o.root ? { root: o.root } : {}), ...(o.configDir ? { configDir: o.configDir } : {}) };
  // No owner's credential is handed on: cards that only the owner may see stay unseen here.
  const decisions = { ledger: o.ledger, authorize: () => true, ownerProof: () => false, signer: null };
  let rows = new Map<string, { path: string; yes: unknown; no?: unknown; graph: boolean; as?: string }>();
  return aloneSources(root, {
    down: async (id) => takeDown(root, o.runner.store, id),
    stop: async (id) => o.runner.stopDevice?.(id) ?? 'gone',
    away: net.away,
    ...(net.isAway ? { isAway: net.isAway } : {}),
    invite: () => { const can = readCanDo(root); return can.guests ? can.ko : undefined; },
    lostScreen: (text) => { void (o.sendPush ?? sendPushToAll)({ title: 'Screen disconnected', body: text, url: '/app/settings/' }).then((r) => { if (r.errors.length || !r.delivered) debug.log('device-door', 'lost-notice-undelivered', { attempted: r.attempted, delivered: r.delivered, errors: r.errors.length }); }).catch((error: unknown) => debug.log('device-door', 'lost-notice-failed', { error: error instanceof Error ? error.name : 'unknown' })); },
    onNews: (tell) => o.runner.store.onNews(tell),
    async work(all = false) {
      const can = readCanDo(root);
      const work: RawWork[] = o.runner.store.list().filter((w) => !isTakenDown(root, w.id)).slice(0, all ? undefined : RECENT).map((kept) => o.runner.get(kept.id) ?? kept).map((all) => {
        // A guest asked for two things and only his drawing came out: it is shown, whatever became of the rest. On an ordinary day the whole request is shown as it stands.
        const deeds = all.seats.filter((s) => GUEST_DEEDS.includes(s.graphId)), out = can.guests && all.seats.length > 1 && deeds.every((s) => s.status === 'done' || s.status === 'failed') ? deeds.filter((s) => s.status === 'done').at(-1) : undefined;
        const timedOut = !!can.guests && guestTimeoutRecorded(root, all.seats);
        const w = timedOut ? { ...all, status: 'failed' as const, summary: GUEST_BUSY } : out ? { ...all, status: 'done' as const, summary: draftOf(root, out) ?? '', seats: [out] } : all;
        // With guests nothing of an ordinary job is shown, neither its sentence nor what was made of it, until the host has read both and said yes.
        const shown = (s: { readonly title: string; readonly seat: string; readonly graphId: string }) => can.guests ? plainTitle(s.title, s) : s.title;
        const own = onTheWall(w, { root, written: o.runner.written?.(w.id) }), host = !!can.guests && !own && w.seats.length > 0 && w.seats.every((s) => saidYes(root, s)), named = w.seats.map(shown).join(', ');
        const wall = own ?? (host ? { text: named, said: named, step: '' } : can.guests ? UNREAD : null), read = !can.guests || host || (own && new Set(w.seats.map((s) => s.graphId)).size < 2); return { id: w.id, text: wall?.text ?? w.text, ...(wall ? { said: wall.said, ...(wall.picture !== undefined ? { picture: wall.picture } : {}), ...(wall.pair ? { pair: wall.pair } : {}), ...(wall.toast ? { toast: wall.toast } : {}), ...(wall.posters ? { posters: wall.posters } : {}) } : {}), ...(!timedOut && w.status === 'failed' && w.summary === POSTERS_FAILED ? { unable: POSTERS_FAILED } : {}), ...(!timedOut && w.status === 'failed' && !plainWhy(w.summary) && w.seats.length && w.seats.every((s) => !s.runId) ? { unable: w.seats.every((s) => s.reason === NOTHING_OFFERED) ? NOTHING_OFFERED : notYet(w.text, can) } : {}), ...(w.note ? { note: w.note } : {}), status: w.status, start: Date.parse(w.createdAt), summary: read ? w.summary : '', ...(timedOut ? { why: GUEST_BUSY } : w.status === 'failed' && plainWhy(w.summary) ? { why: plainWhy(w.summary)! } : {}),
        seats: w.seats.map((s) => { const made = s.status === 'done' && (!can.guests || host) ? draftOf(root, s) : undefined; return { name: s.seat, title: wall && !host && (can.guests || !wall.graph || wall.graph === s.graphId) ? wall.step : shown(s), status: s.status, ...(made ? { made } : {}) }; }) }; });
      return [...helper.work(), ...work];
    },
    async asks() {
      const [g, d] = await Promise.all([(o.approvals ?? handleGraphApprovals)(new Request(`${at}/v1/graph-approvals`), { ...place, authorize: () => true }), handleDecisions(new Request(`${at}/v1/decisions?status=open`), decisions)]);
      if (!g.ok) throw new Error(`graph approvals unavailable: ${g.status}`);
      if (!d.ok) throw new Error(`decisions unavailable: ${d.status}`);
      const hidden = new Set(o.runner.store.list().filter((w) => isTakenDown(root, w.id)).flatMap((w) => w.seats.map((s) => `${s.graphId}/${s.runId}`)));
      const all = ((await g.json()) as { items: GraphRow[] }).items.filter((q) => !hidden.has(`${q.graphId}/${q.runId}`)), cards = ((await d.json()) as { decisions: DecisionRow[] }).decisions;
      const recent = o.runner.store.list().filter((w) => !isTakenDown(root, w.id)).slice(0, RECENT).map((kept) => o.runner.get(kept.id) ?? kept);
      const work = new Map(recent.flatMap((w) => w.seats.map((s) => [`${s.graphId}/${s.runId}`, { id: w.id, title: s.title, from: w.from }] as const)));
      // The list of all runs may be ten seconds old. A question of a request on this screen is read now, and is the newer word about its run.
      const now = approvalsOf(recent.flatMap((w) => w.approvals), root, o.configDir), graphs = [...new Map([...all, ...now].map((q) => [`${q.graphId}/${q.runId}`, q])).values()];
      const guests = !!readCanDo(root).guests;
      const next: typeof rows = new Map(), hush = guests ? { hush: true as const } : {};
      const out: RawAsk[] = helper.asks();
      // A guest's line that no AI could read. Whoever decides sees the words, on a device of his own. After three minutes it is a new question, so that the wrist feels it again.
      for (const w of o.runner.store.list()) if (w.held && !isTakenDown(root, w.id)) out.push({ key: `${BOOK}${w.id}`, title: Date.now() - Date.parse(w.createdAt) < HELD_LONG_MS ? '손님이 남긴 방명록 한 줄이에요. 올릴까요?' : '방명록 한 줄이 아직 기다려요. 올릴까요?', draft: w.held, reversible: true, can: ['yes', 'no'], as: w.held, decideOnly: true, ownerOnGuestDay: true });
      for (const q of graphs) {
        const key = `g:${q.graphId}/${q.runId}`, seen = { nodeId: q.nodeId, since: q.since }, parent = work.get(`${q.graphId}/${q.runId}`), draft = draftOf(root, q);
        next.set(key, { graph: true, path: `/v1/graph-approvals/${encodeURIComponent(q.graphId)}/${encodeURIComponent(q.runId)}`, yes: { ...seen, decision: 'approved' }, no: { ...seen, decision: 'rejected' }, as: `${q.nodeId}@${q.since}` });
        out.push({ key, ...(guests && parent?.from !== 'device' && parent?.from !== 'watch' ? { ownerOnGuestDay: true as const } : {}), title: q.message, reversible: q.irreversible === false, can: q.choices ? [] : ['yes', 'no'], as: `${q.nodeId}@${q.since}`, ...(draft ? { draft } : {}), ...(parent ? { work: parent.id, name: parent.title, ...hush } : {}) });
      }
      for (const c of cards) {
        // Only a choice of scope is known to be reversible (the watch keeps the same rule); «yes» is the recommended option, and there is no «no» to give.
        const pick = c.options.find((x) => x.id === c.recommendation?.option), key = `d:${c.id}`;
        if (pick) next.set(key, { graph: false, path: `/v1/decisions/${encodeURIComponent(c.id)}/decide`, yes: { choice: pick.id } });
        out.push({ key, ...(guests ? { ownerOnGuestDay: true as const } : {}), title: c.title, why: pick ? `추천: ${pick.label}` : c.situation, reversible: c.irreversible === false && c.category === 'scope', can: pick ? ['yes'] : [], as: JSON.stringify(c.options) });
      }
      rows = next; // in one step: an answer on its way never meets a half list
      return out;
    },
    async start(text, device, place) { return helper.start(text, device, place) ?? o.runner.submit(text, undefined, 'device', undefined, undefined, device).id; },
    async answer(ask, yes, device) {
      if (ask.key.startsWith(BOOK)) return answerHeld(o.runner.store, root, ask.key.slice(BOOK.length), yes);
      if (ask.key.startsWith('helper:')) return helper.answer(ask.key, yes);
      const row = rows.get(ask.key), body = yes ? row?.yes : row?.no;
      if (!row || !body) return 'gone';
      if (device === 'guest-timeout' && row.as !== ask.as) return 'changed';
      const by = `device:${device}`;
      const answered = row.graph
        ? await handleGraphApprovals(post(row.path, body), { ...place, authorize: () => true, authReason: () => 'device-key', decide: (g, r, d, _by, root, seen, choice) => decideGraphApproval(g, r, d, by, root, seen, choice) })
        : await handleDecisions(post(row.path, { ...(body as object), note: by }), { ...decisions, authenticatedDeviceId: device });
      if (answered.ok) return 'done';
      return answered.status === 409 && ((await answered.json()) as { error?: string }).error === 'changed' ? 'changed' : 'gone';
    },
  });
}
