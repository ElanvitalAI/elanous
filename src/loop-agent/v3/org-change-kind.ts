// LOOP-AGENT v3 executor kind `org-change.observe` — ORG-CHANGE-ALWAYS-TO-OP (대표 11-30 11:0x «주요 보직 변경 등은 OP 가 무조건
// 알게» · «배치도 그렇고요 els»). A whole body as ONE shared kind (no per-agent TS): graphs/triggers/org-change-notify.yaml runs it
// (owner AUD · supervised by loop:judge-butler — the same owner as AUD's audit graph · its supervises: org-change-notify · KPI
// org_change_unseen).
//
// observe = ① the landings: main's first-parent commits since the cursor that touched a canon file of the pack (seat-roles ·
//   org-map DEFAULT_ORG · agent.yaml · 주소록 · ✋ 사다리) → before/after docs → kit/org-change repoCards (one card per PR) ⊕ the
//   operations ledgers (seat-registry · 주소 덮어쓰기) tick to tick → opsCards ⊕ the els journal tick to tick (spaces · seat /
//   sub-coordinator / loop-view tabs) attributed to the server's layout audit → OP's events wait for the actor's quiet window
//   (batchLayout) · hand tabs → the DSP ledger only. The first tick of each source is its baseline (never a card).
//   KPI org_change_unseen = OP cards not seen within renotify_after_min (null when the seen receipts cannot be read).
// plan = org-card per queued card (≤ cards_per_tick) ⊕ org-current when the canon changed.
// doors (existing only): the card → livePost kind urgent to OP (the COS door's ① 긴급 lane: router wake-now p0 · OP woken at once)
//   ⊕ one HQ bus `decision` pointer (kit/decision-bus postPointer) · readback org-card-seen (deadline renotify_after_min ·
//   owner AUD) → the runtime's closed loop: deadline → ONE re-notify (this action again) → incident owned by AUD ·
//   org-current → the OP seat memory (seat-memory saveSeatMemory ⊕ pinSeatMemory · the hand-made card in memory.replaces is
//   deleted once).
//
// 세 얼굴: 관측 = <home>/org-change.json (cursor · baselines · pending · posted cards) ⊕ the DSP ledger ⊕ eln loop body
//   org-change-notify status / 판단 근거 = graphs/policies/org-change.yaml ⊕ body.policies (pn) / 수복과 인계 = above · a git /
//   journal / ledger read failure keeps the cursor and baselines (the next tick retries) and says «모름».
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { BodyEnv } from '../registry.js';
import type { ActionResult, AgentBody, Observation, PlannedAction, Subject } from '../runtime.js';
import type { Readback } from '../../kit/incident/index.js';
import { pn } from '../policy-context.js';
import { agentHome } from '../memory.js';
import {
  attribute, batchLayout, busLine, cardBody, layoutEvents, layoutSnap, loadOrgChangePack, opsCards, opsSnapshot, orgChangeNumbers, readSourceText,
  renderOrgCurrent, repoCards, sourceOf, type JournalLike, type LayoutAuditRow, type LayoutEvent, type LayoutSnap, type OrgCard, type OrgChange,
  type OrgChangePack, type RepoCommit, type RepoFile,
} from '../../kit/org-change/index.js';

export const ORG_CHANGE_KIND = 'org-change.observe';

export interface OrgChangeDeps {
  pack(): OrgChangePack | null;
  /** First-parent commits on pack.ref after `cursor` (oldest first · ≤ max) with the canon files they changed · head = the ref's
   *  sha now · cursor null = the baseline (no commits) · reset = the cursor is gone (rewritten history) → baseline at head · null = git unreadable. */
  commits(pack: OrgChangePack, cursor: string | null, max: number): { readonly head: string; readonly commits: readonly RepoCommit[]; readonly reset?: string } | null;
  /** Every canon file at the ref (for the memory card) · null = unreadable. */
  canon(pack: OrgChangePack): { readonly ref: string; readonly files: ReadonlyArray<{ readonly path: string; readonly doc: unknown }> } | null;
  /** The ops ledgers by source id (undefined = absent file) · null = unreadable. */
  ops(pack: OrgChangePack): Readonly<Record<string, unknown>> | null;
  journal(): JournalLike | null;
  layoutAudit(sinceMs: number): readonly LayoutAuditRow[];
  isHand(seat: string, pack: OrgChangePack): boolean;
  loopAgentOf(command: readonly string[] | undefined): string | undefined;
  /** The land ledger's landed row for a PR (true) · none (false) · unreadable (null). */
  landed(pr: number): boolean | null;
  /** One OP card (kind = pack.card_kind) → message id · null = already sent (dedupe) · false = could not send. */
  post(key: string, to: string, body: string, kind: string): number | null | false;
  /** One HQ bus decision pointer → the bus id · null = failed. */
  bus(pack: OrgChangePack, key: string, body: string, refs: readonly string[]): string | null;
  /** Did the recipient see any of these mails? null = the store cannot be read. */
  seen(messageIds: readonly number[]): boolean | null;
  /** Write the OP memory card (pinned) and delete the replaced hand cards · false = refused. */
  remember(pack: OrgChangePack, card: { description: string; body: string }): { ok: boolean; line: string };
}

interface Posted { readonly at: string; readonly title: string; readonly msgIds: readonly number[]; readonly renotified?: string; readonly seenAt?: string }
interface OrgState {
  cursor: string | null;
  ops: Record<string, Record<string, string>> | null;
  layout: LayoutSnap | null;
  layoutAt: string | null;
  pending: LayoutEvent[];
  queue: OrgCard[];
  posted: Record<string, Posted>;
  orgCurrent: { hash: string; at: string; ref?: string } | null;
}
const EMPTY: OrgState = { cursor: null, ops: null, layout: null, layoutAt: null, pending: [], queue: [], posted: {}, orgCurrent: null };
export const orgStatePath = (stateRoot: string, id: string): string => join(agentHome(stateRoot, id), 'org-change.json');
export function readOrgState(stateRoot: string, id: string): OrgState {
  try { return { ...EMPTY, ...(JSON.parse(readFileSync(orgStatePath(stateRoot, id), 'utf8')) as Partial<OrgState>) }; } catch { return { ...EMPTY }; }
}
function writeOrgState(stateRoot: string, id: string, s: OrgState): void {
  const p = orgStatePath(stateRoot, id);
  mkdirSync(dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(s)}\n`);
  renameSync(tmp, p);
}

export function createOrgChangeBody(env: BodyEnv, deps: OrgChangeDeps = liveOrgChangeDeps(env)): AgentBody {
  const id = env.card.id; const from = env.card.address;
  let pack: OrgChangePack | null = null; let memoryDue: { description: string; body: string; hash: string; ref: string } | null = null;
  const st = () => readOrgState(env.stateRoot, id);

  const observe = (ctx: { now: Date }): Observation => {
    const n = orgChangeNumbers(pn);
    pack = deps.pack(); memoryDue = null;
    if (!pack) return { kpi: null, subjects: [], facts: ['org-change 표(graphs/policies/org-change.yaml) 읽기 실패 → 모름'] };
    const s = st(); const facts: string[] = []; const now = ctx.now;
    // ① landings
    const r = deps.commits(pack, s.cursor, n.commitsPerTick);
    if (!r) facts.push(`착지 커밋 읽기 실패(${pack.ref}) → 커서 그대로 · 모름`);
    else if (s.cursor === null || r.reset) { s.cursor = r.head; facts.push(`착지 기준선 ${r.head.slice(0, 12)}${r.reset ? ` (커서 잃음: ${r.reset})` : ''}`); }
    else {
      const cards = repoCards(r.commits, pack, pr => deps.landed(pr));
      s.queue.push(...cards.filter(c => !s.posted[c.key] && !s.queue.some(q => q.key === c.key)));
      if (r.commits.length) s.cursor = r.commits[r.commits.length - 1]!.sha;
      facts.push(`착지 커밋 ${r.commits.length} · 보직 카드 ${cards.length}${r.commits.length >= n.commitsPerTick ? ' · 다음 틱에 이어서' : ''}`);
    }
    // ① operations ledgers
    const docs = deps.ops(pack);
    const dsp: Array<Record<string, unknown>> = [];
    if (!docs) facts.push('운영 원장 읽기 실패 → 모름');
    else {
      const snap = opsSnapshot(pack, docs);
      if (s.ops) {
        const o = opsCards(pack, s.ops, snap, seat => deps.isHand(seat, pack!), now);
        s.queue.push(...o.cards);
        dsp.push(...o.dsp.map((c: OrgChange) => ({ at: now.toISOString(), source: c.source, who: c.who, key: c.key, from: c.from, to: c.to })));
        facts.push(`운영 원장 변경 카드 ${o.cards.length}${o.dsp.length ? ` · 손 ${o.dsp.length} → DSP` : ''}`);
      } else facts.push('운영 원장 기준선');
      s.ops = snap;
    }
    // els 배치
    const j = deps.journal();
    if (!j) facts.push('els journal 읽기 실패 → 모름');
    else {
      const snap = layoutSnap(j, seat => deps.isHand(seat, pack!), deps.loopAgentOf);
      if (s.layout) {
        const since = s.layoutAt ? Date.parse(s.layoutAt) : now.getTime();
        const rows = deps.layoutAudit(since);
        const evs = layoutEvents(s.layout, snap, now).map(e => attribute(e, rows));
        for (const e of evs.filter(x => x.hand)) dsp.push({ at: e.at, source: 'els-layout', who: e.subject, what: e.what, from: e.from, to: e.to, actor: e.actor });
        s.pending.push(...evs.filter(x => !x.hand));
      }
      s.layout = snap; s.layoutAt = now.toISOString();
      const b = batchLayout(s.pending, now, n.layoutBatchMin);
      s.queue.push(...b.ready); s.pending = b.keep;
      if (b.ready.length || b.keep.length) facts.push(`els 배치 카드 ${b.ready.length} · 묶는 중 ${b.keep.length}`);
    }
    if (dsp.length) { try { const p = join(env.stateRoot, pack.layout.dspLedger); mkdirSync(dirname(p), { recursive: true }); appendFileSync(p, dsp.map(x => `${JSON.stringify(x)}\n`).join('')); } catch { facts.push('DSP 원장 쓰기 실패'); } }
    // ③ the memory card from the canon at the ref
    // (re-read only when the ref moved since the last written card — the canon is a few dozen git shows)
    if (!s.orgCurrent || !r || s.orgCurrent.ref !== r.head) {
      const canon = deps.canon(pack);
      if (canon) {
        const m = renderOrgCurrent(pack, canon.files, canon.ref, now.toISOString());
        if (s.orgCurrent?.hash !== m.hash) memoryDue = { ...m, ref: canon.ref };
        else if (s.orgCurrent) s.orgCurrent = { ...s.orgCurrent, ref: canon.ref };
      } else facts.push('정본 읽기 실패 → org-current 그대로');
    }
    // KPI: posted cards not seen within renotify_after_min
    let unseen: number | null = 0;
    for (const [key, p] of Object.entries(s.posted)) {
      // the state keeps a posted card state_keep_h (dedupe of a re-read commit) · then it is history (the msg ledger has it)
      if (now.getTime() - Date.parse(p.at) >= n.stateKeepH * 3_600_000) { delete s.posted[key]; continue; }
      if (p.seenAt || !p.msgIds.length) continue;
      const seen = deps.seen(p.msgIds);
      if (seen === true) { s.posted[key] = { ...p, seenAt: now.toISOString() }; continue; }
      if (seen === null) { unseen = null; continue; }
      if (unseen !== null && now.getTime() - Date.parse(p.at) >= n.renotifyAfterMin * 60_000) unseen += 1;
    }
    writeOrgState(env.stateRoot, id, s);
    const subjects: Subject[] = s.queue.map(c => ({ id: c.key, kind: c.origin, summary: `${c.who.join(' · ')} — ${c.lines.length}건` }));
    facts.unshift(`OP 카드 대기 ${s.queue.length} · 안 본 카드 ${unseen ?? '?'}${memoryDue ? ' · org-current 갱신' : ''}`);
    return { kpi: unseen, subjects, facts };
  };

  const plan: AgentBody['plan'] = (): PlannedAction[] => {
    const n = orgChangeNumbers(pn);
    const out: PlannedAction[] = st().queue.slice(0, n.cardsPerTick).map(c => ({ action: 'org-card', target: c.key, why: `${c.origin} · ${c.who.join(' · ')}` }));
    if (memoryDue && pack) out.push({ action: 'org-current', target: pack.memory.name, why: '정본이 바뀜 — OP 고정 기억 카드 재생성' });
    return out;
  };

  const actions: AgentBody['actions'] = {
    'org-card': {
      describe: '보직·배치 변경 카드 1장을 OP 에(COS 문 ① 긴급 · 깨움) ⊕ HQ 버스 decision 1 — 같은 카드를 아직 안 봤으면 재알림 1회(결과 계약 org-card-seen)',
      run(key, ctx): ActionResult {
        if (!pack) return { ok: false, line: 'org-change 표 없음' };
        const n = orgChangeNumbers(pn); const s = st();
        const readback = (msg: number) => ({ action: 'org-card-seen', target: key, ref: `msg:${msg}`, deadlineMin: n.renotifyAfterMin, owner: pack!.incidentOwner, severity: pack!.incidentSeverity });
        const done = s.posted[key];
        if (done) { // the closed loop's retry: OP has not seen it → one re-notify
          if (done.seenAt) return { ok: true, line: `${key}: 이미 봄` };
          if (done.renotified) return { ok: true, line: `${key}: 재알림 이미 보냄(${done.renotified})` };
          const id2 = deps.post(`org-change:${key}#renotify`, pack.cardTo, `[재알림 · ${n.renotifyAfterMin}분 안 봄] ${done.title}\n원 카드 msg:${done.msgIds[0] ?? '?'}`, pack.cardKind);
          if (id2 === false) return { ok: false, line: `${key}: 재알림 못 보냄` };
          s.posted[key] = { ...done, msgIds: typeof id2 === 'number' ? [...done.msgIds, id2] : done.msgIds, renotified: ctx.now.toISOString() };
          writeOrgState(env.stateRoot, id, s);
          return { ok: true, line: `${key}: 재알림${typeof id2 === 'number' ? ` msg:${id2}` : ' (이미 보냄)'}`, ...(done.msgIds[0] ? { readback: readback(done.msgIds[0]) } : {}) };
        }
        const card = s.queue.find(c => c.key === key);
        if (!card) return { ok: false, line: `${key}: 대기 카드 없음` };
        const body = cardBody(card, from, n.linesPerCard, pack.memory.name);
        const msg = deps.post(`org-change:${key}`, pack.cardTo, body, pack.cardKind);
        if (msg === false) return { ok: false, line: `${key}: OP 카드 못 보냄(다음 틱 재시도)` };
        const bus = deps.bus(pack, `org-change:${key}`, busLine(card, from), [`org-change:${key}`, ...(typeof msg === 'number' ? [`msg:${msg}`] : [])]);
        s.queue = s.queue.filter(c => c.key !== key);
        s.posted[key] = { at: ctx.now.toISOString(), title: body.split('\n')[0]!, msgIds: typeof msg === 'number' ? [msg] : [] };
        writeOrgState(env.stateRoot, id, s);
        return { ok: true, line: `${key}: OP 카드 ${typeof msg === 'number' ? `msg:${msg}` : '(이미 보냄)'} · 버스 ${bus ?? '실패'}`,
          ...(typeof msg === 'number' ? { ref: `msg:${msg}`, readback: readback(msg) } : {}) };
      },
    },
    'org-current': {
      describe: 'OP 고정 기억 카드(org-current)를 정본(seat-roles · org-map · agent.yaml · 주소록 · ✋ 사다리 @ref)에서 다시 만든다 — 손 사본(memory.replaces)은 한 번 지운다',
      run(name, ctx): ActionResult {
        if (!pack || !memoryDue) return { ok: false, line: `${name}: 다시 만들 내용 없음` };
        const r = deps.remember(pack, memoryDue);
        if (r.ok) { const s = st(); s.orgCurrent = { hash: memoryDue.hash, at: ctx.now.toISOString(), ref: memoryDue.ref }; writeOrgState(env.stateRoot, id, s); }
        return { ok: r.ok, line: `${name}: ${r.line}` };
      },
    },
  };

  /** org-card-seen: OP saw any mail of the card (first or re-notify) · null = unreadable (→ «미측정» at the deadline). */
  const readback = (rb: Readback): boolean | null => {
    if (rb.action !== 'org-card-seen') return null;
    const p = st().posted[rb.target];
    if (!p) return null;
    if (p.seenAt) return true;
    return deps.seen(p.msgIds);
  };
  return { observe, plan, actions, readback };
}

// ── live doors (the existing ones) ───────────────────────────────────────────────────────────────────────────────────

export function liveOrgChangeDeps(env: BodyEnv): OrgChangeDeps {
  const git = () => {
    const { gitAt } = require('../../git-fs/smart-run.js') as typeof import('../../git-fs/smart-run.js');
    const { repoRoot } = require('../../domains/schedule-registry.js') as typeof import('../../domains/schedule-registry.js');
    return gitAt(repoRoot(), { timeoutMs: 30_000 });
  };
  const docAt = (g: ReturnType<typeof git>, pack: OrgChangePack, rev: string, path: string): { doc: unknown; unreadable?: string } => {
    const src = sourceOf(pack, path);
    const shown = g(['show', `${rev}:${path}`]);
    if (shown.status !== 0) return { doc: undefined }; // absent on that side (added / deleted)
    try { return { doc: readSourceText(src?.read ?? 'yaml', shown.stdout) }; } catch (e) { return { doc: undefined, unreadable: e instanceof Error ? e.message : String(e) }; }
  };
  return {
    pack: () => loadOrgChangePack().pack,
    commits(pack, cursor, max) {
      try {
        const g = git();
        const h = g(['rev-parse', '--verify', '-q', pack.ref]);
        if (h.status !== 0) return null;
        const head = h.stdout.trim();
        if (cursor === null) return { head, commits: [] };
        if (g(['cat-file', '-e', `${cursor}^{commit}`]).status !== 0) return { head, commits: [], reset: `${cursor.slice(0, 12)} 없음` };
        const paths = pack.sources.map(s => s.path);
        const log = g(['log', '--first-parent', '--reverse', '--format=%H%x09%cI%x09%s', `${cursor}..${pack.ref}`, '--', ...paths]);
        if (log.status !== 0) return null;
        const rows = log.stdout.split('\n').filter(Boolean).slice(0, max).map(l => { const [sha, at, ...rest] = l.split('\t'); return { sha: sha!, at: at!, subject: rest.join('\t') }; });
        const commits: RepoCommit[] = [];
        for (const c of rows) {
          const parent = g(['rev-parse', '--verify', '-q', `${c.sha}^1`]);
          const base = parent.status === 0 ? parent.stdout.trim() : null;
          const names = base ? g(['diff', '--name-only', base, c.sha]) : g(['show', '--name-only', '--format=', c.sha]);
          if (names.status !== 0) return null; // keep the cursor: the next tick re-reads this commit
          const files: RepoFile[] = [];
          for (const path of names.stdout.split('\n').map(x => x.trim()).filter(x => x && sourceOf(pack, x))) {
            const before = base ? docAt(g, pack, base, path) : { doc: undefined };
            const after = docAt(g, pack, c.sha, path);
            const unreadable = before.unreadable ?? after.unreadable;
            files.push({ path, before: before.doc, after: after.doc, ...(unreadable ? { unreadable } : {}) });
          }
          commits.push({ sha: c.sha, at: c.at, subject: c.subject, files });
        }
        // a log longer than max: the cursor moves to the last commit returned (next tick continues)
        return { head, commits };
      } catch { return null; }
    },
    canon(pack) {
      try {
        const g = git();
        const h = g(['rev-parse', '--verify', '-q', pack.ref]);
        if (h.status !== 0) return null;
        const ref = h.stdout.trim();
        const listed = g(['ls-tree', '-r', '--name-only', ref, '--', 'graphs', 'src/org', 'src/kit']);
        if (listed.status !== 0) return null;
        const files = listed.stdout.split('\n').map(x => x.trim()).filter(x => x && sourceOf(pack, x)).flatMap(path => {
          const d = docAt(g, pack, ref, path);
          return d.doc === undefined ? [] : [{ path, doc: d.doc }];
        });
        return { ref, files };
      } catch { return null; }
    },
    ops(pack) {
      try {
        const { defaultSeatStateRoot } = require('../../knowledge/docs-roots.js') as typeof import('../../knowledge/docs-roots.js');
        const seatState = defaultSeatStateRoot();
        const out: Record<string, unknown> = {};
        for (const s of pack.ops) {
          const p = s.path.replace('{stateRoot}', env.stateRoot).replace('{seatState}', seatState);
          out[s.id] = existsSync(p) ? readSourceText(s.read, readFileSync(p, 'utf8')) : undefined;
        }
        return out;
      } catch { return null; }
    },
    journal() {
      try {
        const { loadJournal, elsJournalPath } = require('../../els/journal.js') as typeof import('../../els/journal.js');
        return existsSync(elsJournalPath(env.stateRoot)) ? loadJournal(elsJournalPath(env.stateRoot)) : null;
      } catch { return null; }
    },
    layoutAudit(sinceMs) {
      try {
        const { readLayoutAudit } = require('../../els/layout-audit.js') as typeof import('../../els/layout-audit.js');
        return readLayoutAudit(env.stateRoot, sinceMs) as unknown as LayoutAuditRow[];
      } catch { return []; }
    },
    isHand(seat, pack) {
      try {
        const k = require('../../kit/seat-area/index.js') as typeof import('../../kit/seat-area/index.js');
        // a DECLARED pool hand only (HAND-* · TC-H-* …) — an undeclared seat falls to the default rule and still reaches OP
        // («무조건 알게»: when in doubt it is OP's news, not DSP's noise)
        const r = k.seatRuleOf(seat, k.liveSeatRoles().policy);
        return r.key !== 'default' && r.rule.pool && pack.layout.handKinds.includes(r.rule.kind);
      } catch { return false; }
    },
    loopAgentOf(command) {
      const { loopViewPaneAgent } = require('./loop-view.js') as typeof import('./loop-view.js');
      return loopViewPaneAgent(command);
    },
    landed(pr) {
      try {
        const p = join(env.stateRoot, 'land-graph', 'ledger.jsonl');
        if (!existsSync(p)) return null;
        return readFileSync(p, 'utf8').split('\n').some(l => { try { const r = JSON.parse(l) as { pr?: unknown; event?: unknown }; return r.pr === pr && r.event === 'landed'; } catch { return false; } });
      } catch { return null; }
    },
    post(key, to, body, kind) {
      const { livePostResult } = require('../live.js') as typeof import('../live.js');
      const r = livePostResult(env.stateRoot, env.card, env.card.id)(key, to, body, kind);
      return r === false ? false : typeof r === 'number' ? r : null;
    },
    bus(pack, key, body, refs) {
      try {
        const { postPointer } = require('../../kit/decision-bus/index.js') as typeof import('../../kit/decision-bus/index.js');
        const r = postPointer(env.stateRoot, { type: 'decision', from: env.card.address, body, refs, key, owner: pack.busOwner }, pack.busSpace);
        return r.kind === 'posted' ? r.entry.id : r.id;
      } catch { return null; }
    },
    seen(ids) {
      if (!ids.length) return null;
      const { liveOutcomePorts } = require('../../kit/outcome-check/live.js') as typeof import('../../kit/outcome-check/live.js');
      const { SEEN_STATES } = require('../../kit/outcome-check/index.js') as typeof import('../../kit/outcome-check/index.js');
      const ports = liveOutcomePorts(env.stateRoot);
      let unknown = false;
      for (const m of ids) { const states = ports.receiptStates(m); if (states === null) { unknown = true; continue; } if (states.some(x => SEEN_STATES.includes(x))) return true; }
      return unknown ? null : false;
    },
    remember(pack, card) {
      try {
        const { seatDirFor } = require('../../kit/crown-directive/index.js') as typeof import('../../kit/crown-directive/index.js');
        const sm = require('../../seat-memory/seat-memory.js') as typeof import('../../seat-memory/seat-memory.js');
        const dir = seatDirFor(env.stateRoot, pack.memory.seat);
        const r = sm.saveSeatMemory({ name: pack.memory.name, description: card.description, type: pack.memory.type, body: card.body }, dir, pack.memory.seat,
          { origin: 'org-change', now: new Date(), meta: { kind: pack.memory.kind as never, scope: pack.memory.scope as never, sourceEventId: `org-change:${pack.ref}`, reason: '보직 정본 자동 재생성' } });
        if (!r.ok) return { ok: false, line: `기억 쓰기 거절 — ${r.error.slice(0, 140)}` };
        sm.pinSeatMemory(pack.memory.name, dir);
        const gone = pack.memory.replaces.filter(old => { try { return sm.deleteSeatMemory(old, dir, pack.memory.seat).ok; } catch { return false; } });
        return { ok: true, line: `OP 고정 기억 카드 갱신${gone.length ? ` · 손 카드 ${gone.join(',')} 지움` : ''}` };
      } catch (e) { return { ok: false, line: `기억 쓰기 실패 — ${e instanceof Error ? e.message.slice(0, 140) : String(e)}` }; }
    },
  };
}
