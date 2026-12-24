// COPILOT-ABSORB ② (대표 12-06 18:1x «코파일럿을 흡수하는 형태로») — a Copilot run IS one Elan organ: the conductor
// (COPILOT-GOAL-CONDUCTOR) is the captain, each body it drives (Elanous · Codex · Claude Code · Antigravity — equals) is a member
// tile, each plan part is a node. The run's own event stream (schema v1) becomes organ-event@1 lines, so the chat's Elan stage
// blooms for the run's project and the Work view shows its board and shelf — no Copilot screen of its own.
//
// S: the conductor wrote only <stateRoot>/copilot/<run>/events.jsonl, read by the Copilot page alone.
// C: the stage and the Work board read organ-event@1 (src/kit/elan-organ/events.ts · src/work-canvas/elan-stage.ts) — a second
//    renderer for the same run would be a second schema.
// Q: one pure mapping from a copilot event to the organ lines the stage already draws?
// A: `organLinesOf(event, memo)`: goal → goal.received · plan → organ.formed (parts = nodes, bodies = departments) ⊕ the captain ·
//    part-assigned → member.joined ⊕ assign ⊕ node.started · pane-message → node.progress (from the body) or signal.sent (to it) ·
//    artifact-landed → artifact.produced · receipt → node.done / node.failed · verify → consistency-check (the stage's «review»:
//    the done-when checks with their labels) · needs-you with a card → human.needed carrying the SAME decision (no second card) ·
//    answered → human.replied · autopsy → autopsy · done → organ.dissolved. The store assigns seq; ids are the run's.
//
// 세 얼굴: 관측 = the organ's events.jsonl next to the run's own stream / 판단 근거 = every organ line keeps `copilotSeq` (the run
//          line it came from) / 수복과 인계 = a failed append is logged and the run goes on (the stage is a view, never the run).
import { ASK_CARD } from './ask-here.js';
import type { CopilotArtifact, CopilotBodyId, CopilotCheck, CopilotEvent } from './event-schema.js';
import { BODY_LABEL, checkLabel } from './copilot-view.js';

/** The captain tile (the conductor). */
export const COPILOT_CAPTAIN = 'copilot-conductor';

/** Stage body kind per Copilot body: Elanous runs in process; the external CLIs are child harnesses (elan-stage.yaml bodies.labels). */
const BODY_KIND: Readonly<Record<CopilotBodyId, string>> = { elanous: 'resident', codex: 'child-harness', claude: 'child-harness', agy: 'child-harness' };

/** What the bridge remembers across one run's lines (check labels for verify · which body holds which part). */
export interface OrganBridgeMemo { checks: Map<string, string>; joined: Set<string>; formed: boolean; /** the bodies this run may use (goal.bodies = mode ∩ installed) · null = not told */ bodies: CopilotBodyId[] | null }
export function newOrganBridgeMemo(): OrganBridgeMemo { return { checks: new Map(), joined: new Set(), formed: false, bodies: null } }

/** Pure: the shelf kind of a landed file (graphs/policies/work-canvas.yaml kinds). */
export function artifactKind(a: Pick<CopilotArtifact, 'mime' | 'path'>): string {
  if (a.mime.startsWith('image/')) return 'image';
  if (a.mime === 'text/html') return 'page';
  if (a.mime === 'application/pdf') return 'pdf';
  if (/\.(csv|xlsx?)$/i.test(a.path)) return 'sheet';
  if (a.mime.startsWith('text/') || /\.(md|txt|docx?)$/i.test(a.path)) return 'doc';
  return 'file';
}

/** Pure: one copilot event → the organ-event@1 lines it means (without seq/at/organ — the store stamps them). */
export function organLinesOf(e: CopilotEvent, memo: OrganBridgeMemo): Record<string, unknown>[] {
  // the run's own time (a replay keeps it) and the run line each organ line came from
  const from = { at: e.at, copilotSeq: e.seq };
  const join = (body: CopilotBodyId): Record<string, unknown>[] => {
    if (memo.joined.has(body)) return [];
    memo.joined.add(body);
    return [{ type: 'member.joined', ...from, member: { id: body, name: BODY_LABEL[body], role: 'dept', dept: body, body: BODY_KIND[body] } }];
  };
  switch (e.type) {
    case 'goal':
      // the installed bodies only (the conductor's mode ∩ what launcher detection found on this machine — copilot/live.ts
      // presentBodies): a body that is not installed gets no department and so no tile
      if (Array.isArray(e.bodies)) memo.bodies = [...e.bodies];
      return [{ type: 'goal.received', ...from, goal: e.goal, files: [] }];
    case 'clarified':
      for (const c of e.doneWhen) memo.checks.set(c.id, checkLabel(c as CopilotCheck));
      // COPILOT-ABSORB ③ — the checklist appears at once, every check not run yet (ok: null); each verify round lights them.
      return [{ type: 'consistency-check', ...from, pending: true, text: `${e.doneWhen.length} checks${e.deliverable ? ` · ${e.deliverable}` : ''}`,
        checks: e.doneWhen.map((c) => ({ id: c.id, label: memo.checks.get(c.id)!, ok: null, detail: null })) }];
    case 'plan': {
      const usable = memo.bodies ?? (Object.keys(BODY_LABEL) as CopilotBodyId[]);
      const bodies = Object.fromEntries(usable.map((b) => [b, { label: BODY_LABEL[b] }]));
      const out: Record<string, unknown>[] = [{
        type: 'organ.formed', ...from, title: 'Copilot',
        depts: { captain: { label: 'Copilot', elan: COPILOT_CAPTAIN, captain: true }, ...bodies },
        nodes: e.parts.map((p) => ({ id: p.id, label: p.title, dept: null, deps: [...p.dependsOn] })),
      }];
      if (!memo.formed) {
        memo.formed = true;
        out.push({ type: 'member.joined', ...from, member: { id: COPILOT_CAPTAIN, name: 'Copilot', role: 'captain', body: 'resident' } },
          { type: 'captain.elected', ...from, member: COPILOT_CAPTAIN, why: `round ${e.round}: ${e.parts.length} parts` });
      }
      return out;
    }
    case 'part-assigned':
      return [...join(e.body),
        { type: 'assign', ...from, from: COPILOT_CAPTAIN, to: e.body, tasks: [e.part], text: e.reason, ...(e.attempt > 1 ? { rework: true } : {}) },
        { type: 'node.started', ...from, node: e.part, dept: e.body, elan: e.body, body: BODY_KIND[e.body], note: e.reason }];
    case 'pane-message':
      return e.direction === 'from'
        ? [{ type: 'node.progress', ...from, node: e.part, dept: e.body, elan: e.body, note: e.text }]
        : [{ type: 'signal.sent', ...from, from: COPILOT_CAPTAIN, to: e.body, kind: e.kind, text: e.text }];
    case 'artifact-landed':
      return [{ type: 'artifact.produced', ...from, node: e.part, dept: e.body, elan: e.body,
        artifact: { id: `${e.part}:${e.artifact.path}`, kind: artifactKind(e.artifact), title: e.artifact.path, sub: e.artifact.path, url: e.artifact.path } }];
    case 'receipt': {
      const r = e.receipt;
      return [{ type: r.ended === 'ok' ? 'node.done' : 'node.failed', ...from, node: r.part, dept: r.body, elan: r.body, note: r.ended === 'ok' ? 'handed in' : r.ended }];
    }
    case 'verify':
      return [{ type: 'consistency-check', ...from, round: e.round, pass: e.pass,
        checks: e.results.map((r) => ({ id: r.check, label: memo.checks.get(r.check) ?? r.check, ok: r.ok, detail: r.detail })) }];
    case 'needs-you':
      // a question asked in the chat has no decision to open from the board
      return e.card && !ASK_CARD.test(e.card)
        ? [{ type: 'human.needed', ...from, member: COPILOT_CAPTAIN, decisionId: e.card, ask: e.questions.join(' · ') || e.why, text: e.why }]
        : [{ type: 'signal.sent', ...from, from: COPILOT_CAPTAIN, to: COPILOT_CAPTAIN, kind: 'needs-you', text: e.why }];
    case 'answered':
      return e.card && !ASK_CARD.test(e.card) ? [{ type: 'human.replied', ...from, member: COPILOT_CAPTAIN, decisionId: e.card }] : [];
    case 'autopsy':
      return [{ type: 'autopsy', ...from, member: COPILOT_CAPTAIN, parts: [...e.parts], text: `${e.route}${e.cls ? ` (${e.cls})` : ''} — next: ${e.next}` }];
    case 'done':
      return [{ type: 'organ.dissolved', ...from, reason: `${e.verdict}: ${e.reason}` }];
    default:
      return [];
  }
}
