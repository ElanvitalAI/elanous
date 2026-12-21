// kit/elan-organ/self-levers-judge — JUDGE-BUTLER-ACT-BODY (대표 12-17 15:5x «판정 부분은? 몸을 만들어주세요» · COORD-ACT-BODY-COMMON).
// S: 12-17 15시 KST greens 1–2/h (phase 10) · butler queue 188 cells, 175 on the evidence lane: «r1 core review clear» missing 65 (a
//    landed head no review loop supplies — the bounce went to COS only, 127 mails in 6 h evaporated) · contract sim scene receipt
//    missing ~64 · synthetic receipt 28 · sim infra retry spent · E4 not run. The butler only re-judged (605 door blocks).
// C: each cause has a supply owner with a door: REVIEW-LOOP serves judge requests in the ONE review ledger (requestReview · via judge) ·
//    the gate desk runs a sim-scene job on the PR head (#47334 rule) · DSP supplies receipts (#47330 judge-evidence-rerequest) · TC owns
//    a shared defect. Nobody pulled them on a greens breach.
// A: four levers the shared self-breach door pulls in order (self-breach-levers.yaml · coordinator-authority act L2 · per_hour_max):
//    landed-review-core-request — «missing r1 core review clear on #<pr>@<head12>» → the landed head (land ledger · full sha) → ONE
//      core-scope request per head in the review ledger (via judge · cell) → REVIEW-LOOP reviews it (judgeRequestWaits serves `core`).
//      A head already requested / reviewed is not asked twice (the ledger dedupes) · an unresolvable head is left (→ bundle).
//    judge-scene-request — a scene receipt missing on a named PR head («Scene X: src/ux-sim/sim-world/<world>/… head <h12> (PR #n)» ·
//      «<world>/<SCENE> scene receipt» with the PR) → a sim-scene desk job (world · scene · pr · head · cell · by JUDGE-BUTLER — the
//      butler collects it like its own). A reused open job is not a new request.
//    judge-evidence-rerequest — the #47330 mail to the supply member (DSP) for the evidence-lane cells, oldest first.
//    judge-defect-bundle — the largest same-cause group (≥ BUNDLE_MIN cells) → ONE Rx row to TC (verify greens ≥ target) naming the cells
//      — one defect for one cause, never one row per cell · once per cause per day.
// 세 얼굴: 관측 = the review ledger rows (via judge · scope core · cell) ⊕ desk jobs (by JUDGE-BUTLER) ⊕ the tc organ Rx row ⊕ the
//   self-breach row (how many requested · left) / 판단 근거 = the butler's own last queue (last-tick.json · lane evidence) ⊕ the land
//   ledger (landed heads) / 수복과 인계 = a request / job / mail / row — nothing to undo (the undo file records the requests) · settle
//   verify on greens/h · nothing to request → the next lever → TC → COS → OP.
import type { TickReport } from '../../judge-butler/body.js';
import type { SelfLever } from './self-breach-act.js';

const LIST_MAX = 10; // not-policy: one pull asks at most this many heads / scenes (the rest ride the next pull)
const BUNDLE_MIN = 5; // not-policy: «a shared cause» = at least this many cells blocked by the same reason class
export interface EvidenceRow { readonly cell: string; readonly lane?: string; readonly reason?: string; readonly why?: string; readonly since?: string }
export interface LandedRow { readonly pr: number; readonly head: string; readonly event: string }

/** runTick clips queue summaries. Demand and execution must see the same complete
 * refusal, and only for a matching cell and prefix from this tick. */
export function judgeEvidenceQueue(tick: Pick<TickReport, 'queue' | 'signRefused'>) {
  const reasons = new Map(tick.signRefused?.map(r => [r.cell, r.why]));
  return tick.queue?.map(row => {
    const why = reasons.get(row.cell);
    return row.lane === 'evidence' && row.why && typeof why === 'string' && why.startsWith(row.why)
      ? { ...row, why } : row;
  }) ?? null;
}

/** The reason class of a blocked cell (one cause = one defect) · pure. */
export function causeOf(why: string): 'review-core' | 'synthetic' | 'sim-infra' | 'scene' | 'e4' | 'other' {
  if (/review[_ -]?core|core review/iu.test(why)) return 'review-core';
  if (/synthetic/iu.test(why)) return 'synthetic';
  if (/infra|인프라/iu.test(why)) return 'sim-infra';
  if (/scene|장면|sim world|시뮬/iu.test(why)) return 'scene';
  if (/\bE4\b/u.test(why)) return 'e4';
  return 'other';
}

/** #47387 r1 m4 · m2: the landed head of `pr` whose FULL 40-hex sha starts with the head the reason names (≥ 12 hex) — a short /
 *  malformed ledger head, a head the reason does not name, a PR not landed = null (fail closed: nothing is requested). */
/** #47387 r1c m1-2 · r1d: a scene exists at a head ONLY when the sim registry AT that head registers it — the world's pack YAML files
 *  (`scenarios[].id → module`, read with git at the head · registryAt) · no text pattern over sources (a comment naming the id is not
 *  a registration) · the reason's module is never trusted: the registry's module for that id must be the one the reason names (the
 *  same id registered for ANOTHER module = absent) · an unreadable registry = unreadable (never requested — fail closed). Pure. */
export function sceneAtHead(a: SceneAsk, registryAt: JudgeLeverPorts['registryAt']): 'present' | 'absent' | 'unreadable' {
  let reg: ReadonlyMap<string, string | null> | null;
  try { reg = registryAt(a.head, a.world, a.pr); } catch { return 'unreadable'; }
  if (!reg) return 'unreadable';
  if (!reg.has(a.scene)) return 'absent';
  const module = reg.get(a.scene) ?? null;
  if (a.module && module !== a.module) return 'absent';
  return 'present';
}

/** The scenes a world's pack files register: id → module (null = no module line) · a file that does not parse = throw (the caller
 *  fails closed). Pure. */
export function packScenarios(files: readonly string[]): Map<string, string | null> {
  const { parse } = require('yaml') as typeof import('yaml');
  const out = new Map<string, string | null>();
  for (const text of files) {
    const doc = parse(text) as { scenarios?: unknown } | null;
    if (!doc || !Array.isArray(doc.scenarios)) throw new Error('pack without scenarios[]');
    for (const sc of doc.scenarios) {
      const x = sc as { id?: unknown; module?: unknown };
      if (typeof x?.id === 'string' && x.id) out.set(x.id, typeof x.module === 'string' && x.module ? x.module : null);
    }
  }
  return out;
}

const fullHead = (ledger: readonly LandedRow[], pr: number, prefix: string): string | null => {
  const p = prefix.toLowerCase();
  if (!/^[0-9a-f]{12,40}$/u.test(p)) return null;
  let hit: string | null = null;
  for (const r of ledger) {
    if (r.pr !== pr || r.event !== 'landed' || !/^[0-9a-f]{40}$/u.test(r.head) || !r.head.startsWith(p)) continue;
    if (hit && hit !== r.head) return null; // ambiguous short head
    hit = r.head;
  }
  return hit;
};
const oldest = (a: EvidenceRow, b: EvidenceRow) => (Date.parse(a.since ?? '') || 0) - (Date.parse(b.since ?? '') || 0) || a.cell.localeCompare(b.cell);

/** ROSTER-LANDED-NOT-DONE (12-19 11:5x measured: 0.4.20 roster 84 cells merged but yellow · the core-review lever «unresolved heads 76»):
 *  the land TRAIN lands most PRs and writes no `landed` row in the land-graph ledger, so a train-landed head never resolved and its
 *  cell never got the core review / scene job it waits on. The landed heads = the land-graph ledger ⊕ the butler's own PR facts
 *  (pr-facts.json · `merged: true` · `landedHead` = the head GitHub merged — the same fact the butler signs on). Ledger rows first;
 *  a facts row adds only a PR/head the ledger lacks. Malformed rows are skipped (fail closed: a head that is not 40 hex never
 *  resolves). Pure. */
export function landedHeads(ledger: readonly LandedRow[], prFacts: unknown): LandedRow[] {
  const out: LandedRow[] = [...ledger];
  const seen = new Set(ledger.map(r => `${r.pr}@${r.head}`));
  if (!prFacts || typeof prFacts !== 'object') return out;
  for (const row of Object.values(prFacts as Record<string, unknown>)) {
    const f = (row as { facts?: { pr?: unknown; merged?: unknown; landedHead?: unknown } } | null)?.facts;
    if (!f || f.merged !== true || typeof f.pr !== 'number' || !Number.isInteger(f.pr) || typeof f.landedHead !== 'string') continue;
    if (!/^[0-9a-f]{40}$/u.test(f.landedHead)) continue;
    const k = `${f.pr}@${f.landedHead}`;
    if (seen.has(k)) continue;
    seen.add(k); out.push({ pr: f.pr, head: f.landedHead, event: 'landed' });
  }
  return out;
}

/** The core re-review asks: one per landed head · pure. */
export function coreReviewAsks(queue: readonly EvidenceRow[], ledger: readonly LandedRow[]): { asks: Array<{ pr: number; head: string; cells: string[] }>; unresolved: string[] } {
  const by = new Map<string, { pr: number; head: string; cells: string[]; since: number }>(); const unresolved: string[] = [];
  for (const r of [...queue].filter(x => x.lane === 'evidence').sort(oldest)) {
    const m = /core review clear on #(\d+)@([0-9a-f]{12,40})/iu.exec(r.why ?? '');
    if (!m) continue;
    const head = fullHead(ledger, Number(m[1]), m[2]!);
    if (!head) { unresolved.push(r.cell); continue; }
    const k = `${m[1]}@${head}`;
    const cur = by.get(k) ?? { pr: Number(m[1]), head, cells: [], since: Date.parse(r.since ?? '') || 0 };
    cur.cells.push(r.cell); by.set(k, cur);
  }
  return { asks: [...by.values()].sort((a, b) => a.since - b.since || a.pr - b.pr).map(({ pr, head, cells }) => ({ pr, head, cells })), unresolved };
}

/** The scene jobs: world · scene · pr · head named by the reason · pure. */
export interface SceneAsk { readonly cell: string; readonly world: string; readonly scene: string; readonly pr: number; readonly head: string; readonly module: string | null }
export function sceneAsks(queue: readonly EvidenceRow[], ledger: readonly LandedRow[]): { asks: SceneAsk[]; unresolved: string[] } {
  const asks: SceneAsk[] = []; const unresolved: string[] = []; const seen = new Set<string>();
  for (const r of [...queue].filter(x => x.lane === 'evidence').sort(oldest)) {
    const why = r.why ?? '';
    if (causeOf(why) !== 'scene') continue;
    const path = /Scene ([A-Z0-9][A-Z0-9-]*): (src\/ux-sim\/sim-world\/([a-z0-9-]+)\/[A-Za-z0-9._-]+\.ts)/u.exec(why);
    const named = /\b([a-z][a-z0-9-]*)\/([A-Z0-9][A-Z0-9-]+) scene receipt/u.exec(why);
    const world = path?.[3] ?? named?.[1]; const scene = path?.[1] ?? named?.[2];
    const prM = /PR #(\d+)|#(\d+)@/u.exec(why); const pr = prM ? Number(prM[1] ?? prM[2]) : NaN;
    const h = /head ([0-9a-f]{12,40})|#\d+@([0-9a-f]{12,40})/u.exec(why); const prefix = h?.[1] ?? h?.[2] ?? '';
    // #47387 r1 m2: only the PR AND head the reason names — no «last landed head» guess · a head not on the landed ledger = left
    const head = Number.isFinite(pr) && prefix ? fullHead(ledger, pr, prefix) : null;
    if (!world || !scene || !Number.isFinite(pr) || !head) { unresolved.push(r.cell); continue; }
    const k = `${world}/${scene}#${pr}@${head}:${r.cell}`;
    if (seen.has(k)) continue; seen.add(k);
    asks.push({ cell: r.cell, world, scene, pr, head, module: path?.[2] ?? null });
  }
  return { asks, unresolved };
}

/** The largest same-cause group of evidence-lane cells (≥ BUNDLE_MIN) · pure. */
export function defectBundle(queue: readonly EvidenceRow[]): { cause: string; cells: string[] } | null {
  const top = defectGroups(queue)[0];
  return top ? { cause: top[0], cells: [...top[1]].sort() } : null;
}

export function defectGroups(queue: readonly EvidenceRow[]) {
  const g = new Map<string, string[]>();
  for (const r of queue) if (r.lane === 'evidence') { const c = causeOf(r.why ?? ''); g.set(c, [...(g.get(c) ?? []), r.cell]); }
  return [...g].filter(([, cells]) => cells.length >= BUNDLE_MIN).sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
}

export interface JudgeLeverPorts {
  queue(): readonly EvidenceRow[] | null;
  landed(): readonly LandedRow[];
  /** a core-scope request in the review ledger (via judge) · new = a fresh request row · deduped = the head already has one */
  requestCoreReview(a: { pr: number; head: string; cell: string }): 'new' | 'deduped' | 'failed';
  /** the boundary: the scenes the sim registry registers for `world` AT `head` (PR `pr`): id → module · null / throw = unreadable */
  registryAt(head: string, world: string, pr: number): ReadonlyMap<string, string | null> | null;
  submitScene(a: SceneAsk): 'new' | 'reused' | 'failed';
  /** ONE Rx row to TC for the cause (once per cause per day) · false = already written today */
  bundleRow(a: { cause: string; cells: readonly string[]; now: Date; kpi: string; target: number }): boolean;
}

export function landedReviewCoreLever(p: JudgeLeverPorts): SelfLever {
  return {
    // #47387 r1 m3 · r1b m3: the undo file records EVERY candidate this pull may ask (pr · full sha · cell) — the pull issues at most
    // LIST_MAX fresh ones from that same list, so whatever it asks is in the undo file (a deduped head never hides the 11th)
    snapshot: () => { const q = p.queue(); return { coreReviewAsks: q ? coreReviewAsks(q, p.landed()).asks.map(a => ({ pr: a.pr, head: a.head, cell: a.cells[0] })) : [] }; },
    pull: () => {
      const q = p.queue();
      if (!q) return { ok: false, why: 'butler last-tick queue unreadable' };
      const { asks, unresolved } = coreReviewAsks(q, p.landed());
      if (!asks.length) return { ok: false, why: `no review_core-missing cell with a landed head (unresolved heads ${unresolved.length})` };
      const fresh: string[] = []; let dedup = 0; let failed = 0;
      for (const a of asks) {
        if (fresh.length >= LIST_MAX) break;
        const r = p.requestCoreReview({ pr: a.pr, head: a.head, cell: a.cells[0]! });
        if (r === 'new') fresh.push(`#${a.pr}@${a.head.slice(0, 12)}`); else if (r === 'deduped') dedup += 1; else failed += 1;
      }
      if (!fresh.length) return { ok: false, why: `${asks.length} landed head(s) need a core review — all already in the review ledger (${dedup}) or the write failed (${failed})` };
      return { ok: true, why: `core re-review asked of REVIEW-LOOP for ${fresh.length} landed head(s): ${fresh.join(', ')} · already asked ${dedup} · failed ${failed} · unresolved heads ${unresolved.length}` };
    },
  };
}

export function judgeSceneRequestLever(p: JudgeLeverPorts): SelfLever {
  return {
    snapshot: () => { const q = p.queue(); return { sceneAsks: q ? sceneAsks(q, p.landed()).asks : [] }; },
    pull: () => {
      const q = p.queue();
      if (!q) return { ok: false, why: 'butler last-tick queue unreadable' };
      const { asks, unresolved } = sceneAsks(q, p.landed());
      if (!asks.length) return { ok: false, why: `no scene-missing cell names a world/scene on a landed PR head (unresolved ${unresolved.length} — the scene is not in the PR: a hand must write it)` };
      const fresh: string[] = []; let reused = 0; let failed = 0; let absent = 0; let unreadable = 0;
      for (const a of asks) {
        if (fresh.length >= LIST_MAX) break;
        const at = sceneAtHead(a, (h, w, pr) => p.registryAt(h, w, pr));
        if (at !== 'present') { if (at === 'absent') absent += 1; else unreadable += 1; continue; } // fail closed: a scene not at the head is a hand's work
        const r = p.submitScene(a);
        if (r === 'new') fresh.push(`${a.world}/${a.scene} #${a.pr}@${a.head.slice(0, 12)}`); else if (r === 'reused') reused += 1; else failed += 1;
      }
      if (!fresh.length) return { ok: false, why: `${asks.length} scene ask(s) — none submitted: open already ${reused} · refused ${failed} · scene absent at the head ${absent} · head unreadable ${unreadable}` };
      return { ok: true, why: `sim-scene job(s) submitted to the gate desk: ${fresh.join(' · ')} · open already ${reused} · refused ${failed} · absent ${absent} · unreadable ${unreadable} · unresolved ${unresolved.length}` };
    },
  };
}

export function judgeDefectBundleLever(p: JudgeLeverPorts): SelfLever {
  return {
    snapshot: () => { const q = p.queue(); const b = q ? defectBundle(q) : null; return { defectRow: b ? { cause: b.cause, cells: b.cells, rxPrefix: `tc:judge-defect:${b.cause}@` } : null }; },
    pull: ({ now, flow }) => {
      const q = p.queue();
      if (!q) return { ok: false, why: 'butler last-tick queue unreadable' };
      const b = defectBundle(q);
      if (!b) return { ok: false, why: `no cause blocks ≥${BUNDLE_MIN} cells — nothing to bundle` };
      if (!p.bundleRow({ cause: b.cause, cells: b.cells, now, kpi: flow.kpi, target: flow.target })) return { ok: false, why: `the ${b.cause} defect (${b.cells.length} cells) is already with TC today` };
      return { ok: true, why: `one defect row to TC: ${b.cells.length} cells blocked by ${b.cause} (${b.cells.slice(0, 5).join(', ')}${b.cells.length > 5 ? ' …' : ''})` };
    },
  };
}

export function liveJudgePorts(stateRoot: string): JudgeLeverPorts {
  const { readFileSync } = require('node:fs') as typeof import('node:fs');
  const { join } = require('node:path') as typeof import('node:path');
  const { BUTLER_SEAT, butlerHome } = require('../../judge-butler/memory.js') as typeof import('../../judge-butler/memory.js');
  return {
    queue: () => { try { const t = JSON.parse(readFileSync(join(butlerHome(stateRoot), 'last-tick.json'), 'utf8')) as TickReport; return judgeEvidenceQueue(t); } catch { return null; } },
    landed: () => {
      let ledger: readonly LandedRow[] = [];
      try { ledger = (require('../../land-graph/land-graph.js') as typeof import('../../land-graph/land-graph.js')).readLedger(stateRoot).filter(r => r.event === 'landed' && !r.synthetic); } catch { /* unreadable = none */ }
      let facts: unknown = null;
      try { facts = JSON.parse(readFileSync(join(butlerHome(stateRoot), 'pr-facts.json'), 'utf8')); } catch { /* unreadable = none */ }
      return landedHeads(ledger, facts);
    },
    requestCoreReview: ({ pr, head, cell }) => {
      try {
        const { liveReviewIo } = require('../stage-ledger/review-live.js') as typeof import('../stage-ledger/review-live.js');
        const { requestReview } = require('../stage-ledger/review.js') as typeof import('../stage-ledger/review.js');
        const io = liveReviewIo(stateRoot);
        if (!io) return 'failed';
        const r = requestReview(io, { pr, head, actor: BUTLER_SEAT, via: 'judge', reason: `judge-butler core ${cell}`, scope: 'core', cell });
        return !r.ok ? 'failed' : r.deduped ? 'deduped' : 'new';
      } catch { return 'failed'; }
    },
    registryAt: (head, world, pr) => {
      if (!/^[0-9a-f]{40}$/u.test(head) || !/^[a-z0-9-]+$/u.test(world)) return null;
      const { gitSceneSourceAt } = require('../requirement-judge/sim-evidence-scenes.js') as typeof import('../requirement-judge/sim-evidence-scenes.js');
      const { HQ_REPO_DIR } = require('../../release-loop/green-triage.js') as typeof import('../../release-loop/green-triage.js');
      const { spawnSync } = require('node:child_process') as typeof import('node:child_process');
      gitSceneSourceAt(HQ_REPO_DIR)(head, 'package.json', pr); // brings the head in (private ref · throws = unreadable)
      const dir = `src/ux-sim/worlds/packs/${world}`;
      const ls = spawnSync('git', ['-C', HQ_REPO_DIR, 'ls-tree', '--name-only', `${head}:${dir}`], { encoding: 'utf8', timeout: 60_000 });
      if (ls.status !== 0) return null;
      const texts: string[] = [];
      for (const f of ls.stdout.split('\n').filter(x => /\.ya?ml$/u.test(x))) {
        const r = spawnSync('git', ['-C', HQ_REPO_DIR, 'show', `${head}:${dir}/${f}`], { encoding: 'utf8', timeout: 60_000, maxBuffer: 16 * 1024 * 1024 });
        if (r.status !== 0) return null;
        texts.push(r.stdout);
      }
      return packScenarios(texts);
    },
    submitScene: ({ cell, world, scene, pr, head }) => {
      try {
        const gl = require('../gate-desk/live.js') as typeof import('../gate-desk/live.js');
        const gd = require('../gate-desk/index.js') as typeof import('../gate-desk/index.js');
        const r = gd.submit(gl.liveDeskStore(stateRoot), gl.loadJobKinds(), { kind: 'sim-scene', by: BUTLER_SEAT, params: { world, scene, pr: String(pr), head, cell } }, Date.now());
        return r.reused && !r.requeued ? 'reused' : 'new';
      } catch { return 'failed'; }
    },
    bundleRow: (a) => judgeBundleRow(stateRoot, a),
  };
}

/** The tc organ Rx row for one shared cause (once per cause per day · actor TC · succession COS → OP). */
export function judgeBundleRow(stateRoot: string, a: { cause: string; cells: readonly string[]; now: Date; kpi: string; target: number }): boolean {
  const el = require('../elan-ledger/index.js') as typeof import('../elan-ledger/index.js');
  const ledger = el.loadElanLedgerPolicy();
  const id = `tc:judge-defect:${a.cause}@${a.now.toISOString().slice(0, 10)}`;
  const rx = el.rxRow({ id, elan: 'judge-butler', kpi: a.kpi, symptom: `${a.cells.length} cells blocked by ${a.cause}: ${a.cells.slice(0, 20).join(', ')}${a.cells.length > 20 ? ' …' : ''}`,
    actor: 'TC', door: `one defect cell for the shared cause ${a.cause} (the butler cannot supply it — fix the cause once, not per cell)`, due: new Date(a.now.getTime() + ledger.rx.handoffDueMin * 60_000).toISOString(), // not-policy: unit conversion (due = the ledger's hand-off window)
    verify: `${a.kpi} >= ${a.target}`, succession: ['COS', 'OP'] }, a.now, ledger);
  return el.appendRxOnce(el.rxPath(stateRoot, 'organ', { organ: 'tc' }, ledger), [rx], () => ({ organ: 'tc', owner: 'TC' })).length > 0;
}

/** JUDGE-BUTLER's levers for its own breach (order = self-breach-levers.yaml). `rerequest` = the #47330 lever wrapped (DSP mail). */
export function judgeSelfLevers(p: JudgeLeverPorts, rerequest: SelfLever | undefined): Record<string, SelfLever> {
  return { 'landed-review-core-request': landedReviewCoreLever(p), 'judge-scene-request': judgeSceneRequestLever(p), ...(rerequest ? { 'judge-evidence-rerequest': rerequest } : {}), 'judge-defect-bundle': judgeDefectBundleLever(p) };
}
