// DESKTOP-COPILOT-VIEW — the one pure fold from the copilot event stream (schema v1 · src/copilot/event-schema.ts ·
// 내부 문서 `COPILOT-GOAL-CONDUCTOR` §3) to what a copilot surface shows.
//
// S: the conductor (COPILOT-GOAL-CONDUCTOR) writes one stream per run; the TUI prints it line by line (copilot-cli.ts).
// C: the desktop view and the next surface (DESKTOP-STAGE-ON-PANES: badges, bubbles, arrows, done-when meter, artifact chips over
//    the pane grid) must not each fold those events their own way, and must not keep a second schema.
// Q: one function from the conductor's own events to a view model both surfaces render?
// A: `copilotView(lines)` validates each line with the conductor's `copilotEventProblems` (invalid lines are counted, never
//    thrown) and folds goal · done-when (with the latest verify) · plan parts · bodies · interactions · shelf · Needs you · done.
//    No React, no I/O: the page, the sim scene and the stage overlay share this file.
//
// 세 얼굴: 관측 = `view.counts` (folded · invalid) / 판단 근거 = every row keeps the `seq` of the line that made it /
//          수복과 인계 = a malformed line is counted, not fatal; a `needs-you` stays open until an `answered` for its card.
import {
  copilotEventProblems,
  type CopilotArtifact, type CopilotBodyId, type CopilotCheck, type CopilotEvent, type CopilotVia,
} from './event-schema';

export type CopilotPartStatus = 'waiting' | 'running' | 'checking' | 'done' | 'retry' | 'failed';
export type CopilotMemberState = 'running' | 'idle' | 'needs-you' | 'done' | 'failed';

export interface CopilotDoneWhenRow { readonly id: string; readonly label: string; readonly part: string | null; readonly ok: boolean | null; readonly detail: string | null }
export interface CopilotPlanRow {
  readonly id: string; readonly title: string; readonly kind: string; readonly dependsOn: readonly string[];
  readonly body: CopilotBodyId | null; readonly via: CopilotVia | null; readonly attempt: number; readonly status: CopilotPartStatus;
  readonly checks: readonly string[];
}
/** One body as a copilot member — also the badge DESKTOP-STAGE-ON-PANES draws over its pane. */
export interface CopilotMemberMessage {
  readonly seq: number;
  readonly part: string;
  readonly direction: 'to' | 'from';
  readonly kind: 'brief' | 'handoff' | 'steer' | 'progress' | 'tool' | 'reply';
  readonly text: string;
}
export interface CopilotMember {
  readonly body: CopilotBodyId; readonly via: CopilotVia; readonly role?: string; readonly brain?: string;
  readonly parts: readonly string[]; readonly state: CopilotMemberState;
  readonly lastLine: string | null; readonly lastMessage?: CopilotMemberMessage | null; readonly seq: number;
}
export interface CopilotHandoff {
  readonly seq: number;
  readonly at: string;
  readonly part: string;
  readonly fromBody: CopilotBodyId | null;
  readonly toBody: CopilotBodyId;
  readonly kind: 'brief' | 'handoff' | 'steer' | 'reassign';
  readonly text: string;
}
export interface CopilotTimelineRow {
  readonly seq: number; readonly at: string; readonly part: string; readonly body: CopilotBodyId;
  readonly direction: 'to' | 'from'; readonly kind: 'brief' | 'handoff' | 'steer' | 'progress' | 'tool' | 'reply'; readonly text: string;
}
export interface CopilotShelfItem { readonly seq: number; readonly at: string; readonly part: string; readonly body: CopilotBodyId; readonly artifact: CopilotArtifact }
export interface CopilotAsk { readonly seq: number; readonly card: string | null; readonly questions: readonly string[]; readonly choices?: readonly (readonly string[])[]; readonly why: string }
export interface CopilotNote { readonly seq: number; readonly kind: 'verify' | 'autopsy'; readonly text: string; readonly ok: boolean }

export interface CopilotView {
  readonly run: string | null;
  readonly goal: { readonly goal: string; readonly workdir: string; readonly git: boolean; readonly mode: string } | null;
  readonly deliverable: string | null;
  readonly doneWhen: readonly CopilotDoneWhenRow[];
  readonly plan: readonly CopilotPlanRow[];
  readonly members: readonly CopilotMember[];
  /** Newest first. */
  readonly timeline: readonly CopilotTimelineRow[];
  /** Newest first · briefs, handoffs, steers, and reassignments between bodies/panes. */
  readonly handoffs?: readonly CopilotHandoff[];
  /** Newest first · one row per path (the latest landing wins). */
  readonly shelf: readonly CopilotShelfItem[];
  /** Open asks (no `answered` for the card yet), oldest first. */
  readonly needsYou: readonly CopilotAsk[];
  /** Verify rounds and autopsies, newest first. */
  readonly notes: readonly CopilotNote[];
  /** Done-when meter: checks passing in the latest verify / all checks. */
  readonly progress: { readonly done: number; readonly total: number };
  readonly finished: { readonly verdict: 'done' | 'needs-you' | 'failed'; readonly reason: string; readonly rounds: number; readonly turns: number; readonly humanAsks: number } | null;
  readonly lastSeq: number;
  readonly counts: { readonly folded: number; readonly invalid: number };
}

export const EMPTY_COPILOT_VIEW: CopilotView = {
  run: null, goal: null, deliverable: null, doneWhen: [], plan: [], members: [], timeline: [], handoffs: [], shelf: [], needsYou: [], notes: [],
  progress: { done: 0, total: 0 }, finished: null, lastSeq: 0, counts: { folded: 0, invalid: 0 },
};

export const BODY_LABEL: Readonly<Record<CopilotBodyId, string>> = { elanous: 'Elanous', codex: 'Codex', claude: 'Claude Code', agy: 'Antigravity' };

/** What a check asks, as a person reads it. */
export function checkLabel(c: CopilotCheck): string {
  if (c.kind === 'file') return c.contains ? `${c.path} contains «${c.contains}»` : `${c.path} exists`;
  if (c.kind === 'command') return `\`${c.argv.join(' ')}\` succeeds`;
  return c.question;
}

/**
 * Stream lines (any order, one run) → the view. Lines are applied in `seq` order; a repeated seq is applied once; a line the
 * conductor's validator rejects is counted in `counts.invalid`. A stream holding several runs keeps the run of the newest `goal`.
 */
export function copilotView(lines: readonly unknown[]): CopilotView {
  let invalid = 0;
  const valid: CopilotEvent[] = [];
  for (const line of lines) {
    if (copilotEventProblems(line).length) { invalid += 1; continue; }
    valid.push(line as CopilotEvent);
  }
  const lastGoal = [...valid].reverse().find((e) => e.type === 'goal');
  const run = lastGoal?.run ?? valid[0]?.run ?? null;
  const seen = new Set<number>();
  const events = valid.filter((e) => e.run === run).sort((a, b) => a.seq - b.seq).filter((e) => (seen.has(e.seq) ? false : (seen.add(e.seq), true)));

  let goal: CopilotView['goal'] = null;
  let deliverable: string | null = null;
  let checks: CopilotCheck[] = [];
  const checkResult = new Map<string, { ok: boolean; detail: string }>();
  const parts = new Map<string, { title: string; kind: string; dependsOn: readonly string[]; checks: readonly string[] }>();
  const partOrder: string[] = [];
  const assigned = new Map<string, { body: CopilotBodyId; via: CopilotVia; attempt: number }>();
  const partStatus = new Map<string, CopilotPartStatus>();
  const members = new Map<CopilotBodyId, { via: CopilotVia; role: string; brain: string; parts: string[]; state: CopilotMemberState; lastLine: string | null; lastMessage: CopilotMemberMessage | null; seq: number }>();
  const timeline: CopilotTimelineRow[] = [];
  const handoffs: CopilotHandoff[] = [];
  const shelf = new Map<string, CopilotShelfItem>();
  const asks = new Map<string, CopilotAsk>();
  const notes: CopilotNote[] = [];
  const lastEnded = new Map<CopilotBodyId, string>();
  let finished: CopilotView['finished'] = null;
  const askKey = (card: string | null, seq: number): string => card ?? `seq:${seq}`;
  const brainFor = (via: CopilotVia): string => (via === 'native' ? 'native' : via === 'pty' ? 'screen' : 'structured');

  for (const e of events) {
    switch (e.type) {
      case 'goal': goal = { goal: e.goal, workdir: e.workdir, git: e.git, mode: e.mode }; break;
      case 'clarified': deliverable = e.deliverable; checks = [...e.doneWhen]; break;
      case 'needs-you': asks.set(askKey(e.card, e.seq), { seq: e.seq, card: e.card, questions: e.questions, ...(e.choices ? { choices: e.choices } : {}), why: e.why }); break;
      case 'answered': if (e.card) asks.delete(e.card); break;
      case 'plan':
        for (const p of e.parts) {
          if (!parts.has(p.id)) partOrder.push(p.id);
          parts.set(p.id, { title: p.title, kind: p.kind, dependsOn: p.dependsOn, checks: p.checks });
          if (!partStatus.has(p.id)) partStatus.set(p.id, 'waiting');
        }
        break;
      case 'part-assigned': {
        const prev = assigned.get(e.part);
        assigned.set(e.part, { body: e.body, via: e.via, attempt: e.attempt });
        partStatus.set(e.part, 'running');
        const p = parts.get(e.part);
        const role = p?.kind || 'member';
        const brain = brainFor(e.via);
        const m = members.get(e.body);
        members.set(e.body, {
          via: e.via, role, brain,
          parts: m ? [...new Set([...m.parts, e.part])] : [e.part],
          state: 'running', lastLine: m?.lastLine ?? null, lastMessage: m?.lastMessage ?? null, seq: e.seq,
        });
        if (prev && prev.body !== e.body) {
          handoffs.push({ seq: e.seq, at: e.at, part: e.part, fromBody: prev.body, toBody: e.body, kind: 'reassign', text: e.reason || `Reassigned ${e.part}` });
        } else if (p && p.dependsOn.length > 0) {
          for (const dep of p.dependsOn) {
            const fromBody = assigned.get(dep)?.body;
            if (fromBody && fromBody !== e.body) {
              handoffs.push({ seq: e.seq, at: e.at, part: e.part, fromBody, toBody: e.body, kind: 'handoff', text: `${dep} → ${e.part}: ${p.title}` });
            }
          }
        }
        break;
      }
      case 'pane-message': {
        timeline.push({ seq: e.seq, at: e.at, part: e.part, body: e.body, direction: e.direction, kind: e.kind, text: e.text });
        const m = members.get(e.body);
        if (m) {
          members.set(e.body, {
            ...m,
            lastLine: e.direction === 'from' ? e.text : m.lastLine,
            lastMessage: { seq: e.seq, part: e.part, direction: e.direction, kind: e.kind, text: e.text },
            seq: e.seq,
          });
        }
        if (e.kind === 'handoff') {
          const deps = parts.get(e.part)?.dependsOn ?? [];
          const fromBody = deps.map((d) => assigned.get(d)?.body).find((b): b is CopilotBodyId => !!b && b !== e.body) ?? null;
          const existingIdx = handoffs.findIndex((h) => h.part === e.part && h.toBody === e.body && h.kind === 'handoff' && h.fromBody === fromBody);
          const next: CopilotHandoff = { seq: e.seq, at: e.at, part: e.part, fromBody, toBody: e.body, kind: 'handoff', text: e.text };
          if (existingIdx >= 0) handoffs[existingIdx] = next;
          else handoffs.push(next);
        } else if (e.kind === 'brief' || e.kind === 'steer') {
          handoffs.push({ seq: e.seq, at: e.at, part: e.part, fromBody: null, toBody: e.body, kind: e.kind, text: e.text });
        }
        break;
      }
      case 'artifact-landed': shelf.set(e.artifact.path, { seq: e.seq, at: e.at, part: e.part, body: e.body, artifact: e.artifact }); break;
      case 'receipt': {
        const r = e.receipt;
        lastEnded.set(r.body, r.ended);
        // the part's own checks are a first look; verify decides (a red receipt check does not mean the conductor retries yet)
        partStatus.set(r.part, r.ended === 'ok' ? 'checking' : 'retry');
        for (const c of r.checks) checkResult.set(c.check, { ok: c.ok, detail: c.detail });
        const m = members.get(r.body);
        if (m) {
          const busy = [...assigned.entries()].some(([part, a]) => a.body === r.body && part !== r.part && partStatus.get(part) === 'running');
          members.set(r.body, { ...m, state: busy ? 'running' : r.ended === 'asks' ? 'needs-you' : 'idle', seq: e.seq });
        }
        break;
      }
      case 'verify':
        for (const res of e.results) checkResult.set(res.check, { ok: res.ok, detail: res.detail });
        for (const id of partOrder) {
          const own = parts.get(id)!.checks;
          if (!own.length || partStatus.get(id) === 'waiting') continue;
          partStatus.set(id, own.every((c) => checkResult.get(c)?.ok === true) ? 'done' : 'retry');
        }
        notes.push({ seq: e.seq, kind: 'verify', ok: e.pass, text: `Round ${e.round}: ${e.results.filter((r) => r.ok).length} of ${e.results.length} checks pass` });
        break;
      case 'autopsy': {
        const next = { retry: 'try again on the same body', reassign: 'hand it to another body', card: 'ask you' }[e.next];
        notes.push({ seq: e.seq, kind: 'autopsy', ok: false, text: `${e.parts.join(', ')}: ${e.route}${e.cls ? ` (${e.cls})` : ''} — next: ${next}` });
        break;
      }
      case 'done':
        finished = { verdict: e.verdict, reason: e.reason, rounds: e.rounds, turns: e.turns, humanAsks: e.humanAsks };
        if (e.verdict === 'done') for (const id of partOrder) partStatus.set(id, 'done');
        if (e.verdict === 'failed') for (const id of partOrder) if (partStatus.get(id) !== 'done') partStatus.set(id, 'failed');
        for (const [body, m] of members) {
          // a body whose last try ended in an error is «failed» even when another body finished the goal (a reassign)
          const ownEnd = lastEnded.get(body);
          members.set(body, { ...m, state: ownEnd && ownEnd !== 'ok' ? 'failed' : e.verdict === 'done' ? 'done' : e.verdict === 'failed' ? 'failed' : m.state === 'running' ? 'idle' : m.state });
        }
        break;
    }
  }
  const open = [...asks.values()].sort((a, b) => a.seq - b.seq);
  const doneWhen = checks.map((c) => {
    const r = checkResult.get(c.id);
    return { id: c.id, label: checkLabel(c), part: c.part ?? null, ok: r ? r.ok : null, detail: r ? r.detail : null };
  });
  return {
    run, goal, deliverable, doneWhen,
    plan: partOrder.map((id) => {
      const p = parts.get(id)!;
      const a = assigned.get(id);
      return { id, title: p.title, kind: p.kind, dependsOn: p.dependsOn, checks: p.checks, body: a?.body ?? null, via: a?.via ?? null, attempt: a?.attempt ?? 0, status: partStatus.get(id) ?? 'waiting' };
    }),
    members: [...members.entries()].map(([body, m]) => ({ body, ...m })),
    timeline: timeline.reverse(),
    handoffs: [...handoffs].sort((a, b) => b.seq - a.seq),
    shelf: [...shelf.values()].sort((a, b) => b.seq - a.seq),
    needsYou: finished?.verdict === 'done' ? [] : open,
    notes: notes.reverse(),
    progress: { done: doneWhen.filter((d) => d.ok === true).length, total: doneWhen.length },
    finished,
    lastSeq: events.at(-1)?.seq ?? 0,
    counts: { folded: events.length, invalid },
  };
}

/** Member label as the person reads it: «Codex · structured». Elanous runs natively, so its way is not shown. */
export function memberLabel(m: Pick<CopilotMember, 'body' | 'via'>): string {
  return m.via === 'native' ? BODY_LABEL[m.body] : `${BODY_LABEL[m.body]} · ${m.via === 'pty' ? 'screen' : 'structured'}`;
}

/** Map a TerminalPaneGrid launcher id (`eln`, `codex`, `claude`, `agy`, `shell`) to a copilot body id. */
export function launcherToCopilotBody(launcher: string | null | undefined): CopilotBodyId | null {
  if (launcher === 'eln' || launcher === 'elanous') return 'elanous';
  if (launcher === 'codex' || launcher === 'claude' || launcher === 'agy') return launcher;
  return null;
}

/** Map a copilot body id (`elanous`, `codex`, `claude`, `agy`) to a TerminalPaneGrid launcher id. */
export function copilotBodyToLauncher(body: CopilotBodyId): 'eln' | 'codex' | 'claude' | 'agy' {
  return body === 'elanous' ? 'eln' : body;
}

/** The note a decision card takes: one answer per line, in question order (the conductor's live port reads it that way). */
export function answerNote(answers: readonly string[]): string {
  return answers.map((a, i) => `${i + 1}) ${a.replace(/\s*\n\s*/g, ' ').trim()}`).join('\n');
}
