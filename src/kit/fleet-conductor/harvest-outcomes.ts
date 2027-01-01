import { causeElsewhere, runtimeLine } from '../../worker/repair-end.js';
import { GREEN_EVIDENCE_PERMISSION } from '../failure-inbox/green-permission.js';
import { childResultOf, classifyEnvelope, type BatchEnvelopeLite, type FleetConductorPolicy } from './index.js';
import { causeInstruction } from './known-failure.js';
import type { BatchRow, GoalRow } from './graph-nodes.js';
import type { GoalOutcome } from './execution-yield.js';
import { BODY, FINE, loadCausePolicy, nameFailures, UNNAMED } from './failure-causes.js';

export function allowsEvidenceClose(g: GoalRow): boolean {
  // Older goal rows can lack a done condition; that alone does not permit evidence close.
  const done = g.done ?? '';
  // Require an affirmative permission and refuse explicit PR requirements, including negated permissions.
  if (/\b(?:must|shall|required to|need to)\s+(?:open|create|submit)\s+(?:a\s+)?(?:pull request|PR)\b|\b(?:pull request|PR)\s+(?:is\s+)?(?:required|mandatory)\b|\b(?:requires?|must have)\s+(?:an?\s+)?(?:pull request|PR)\b|\b(?:do not|don't|never|cannot|can't|must not|may not|not)\b[^.\n;]*\b(?:without (?:opening )?(?:a )?PR|no[- ]PR)\b|\bPR\s+(?:is\s+)?(?:required|mandatory)\b/i.test(done)) return false;
  return !!g.turn?.test || done.includes(GREEN_EVIDENCE_PERMISSION) || /\b(?:may|can|allowed to)\b[^.\n;]*\bwithout (?:opening )?(?:a )?PR\b|\bno[- ]PR\s+(?:is\s+)?(?:allowed|permitted)\b|\bif already green,\s*close without opening a PR\b/i.test(done);
}

export function evidenceCloseInstruction(g: GoalRow): string {
  const conditions = g.contract?.core ?? [];
  const end = conditions.length ? `\nBefore your final result, give exactly one line for each condition below: DONE_CONDITION <id> <proven|not-measured|not-done> <evidence or reason>. Never call an unmeasured condition proven. If any condition is not proven, say part in the pull request and name what remains.\n${conditions.map(c => `${c.id}: ${c.claim}`).join('\n')}\n` : '';
  return causeInstruction(g) + end + (allowsEvidenceClose(g) ? `\nIf the done-when permits closing without a PR and the named tests pass, end with: CHILD_RESULT ${g.id} pr=none test-green <tested commit sha, 40 hex> <positive pass count> pass 0 fail\nHQ runs the test on main itself before it closes the goal.\n` : '');
}

/** What HQ measures itself on the new head of a repair. */
const HQ_CHECK = /pregate|\bcheck|\breview|\bland|\bgreen\b|\brefused\b|착지|초록|리뷰/iu;

/** Translate the body's per-condition receipt into one stable remaining goal. A repair whose open conditions are all a check that HQ makes says
 *  so (`HQ-CHECK`): that is no work left. A condition that is not done, or got no answer, is.
 * A missing, malformed or duplicate answer is not proof. */
export function conditionRest(g: Pick<GoalRow, 'contract'>, summary: string, repair = false): string | null {
  const conditions = g.contract?.core ?? [];
  if (!conditions.length) return null;
  const lines = summary.replaceAll('\\n', '\n').split('\n');
  // A body that answers no condition at all was not asked, or speaks the older way: its REST lines count. One left out among answers is not proof.
  if (!lines.some(l => /^DONE_CONDITION\s/u.test(l.trim()))) return null;
  let work = !repair;
  const remaining = conditions.flatMap(c => {
    const rows = lines.map(line => /^DONE_CONDITION\s+(\S+)\s+(proven|not-measured|not-done)\s+(.+?)\s*$/u.exec(line.trim())).filter(m => m?.[1] === c.id);
    if (rows.length !== 1) work = true;
    if (rows.length !== 1) return [`${c.id}: ${c.claim} (not-measured: ${rows.length ? 'duplicate answers' : 'no valid answer'})`];
    const row = rows[0]!;
    if (row[2] === 'not-done' || (row[2] === 'not-measured' && !HQ_CHECK.test(c.claim))) work = true;
    return row[2] === 'proven' ? [] : [`${c.id}: ${c.claim} (${row[2]}: ${row[3]})`];
  });
  return remaining.length ? `REST: ${work ? 'REMAINING' : 'HQ-CHECK'} — ${remaining.join('; ')}` : null;
}

/** Permission in the goal, and a receipt from the run that the launcher or the mission's worker made itself. A brain can write the same line (12-24). */
export function evidenceClose(g: GoalRow | undefined, e: BatchEnvelopeLite): boolean {
  if (!g || e.state !== 'done') return false;
  const allowed = allowsEvidenceClose(g);
  return !!allowed && e.testedGreen === true && testGreen(e)?.goal === g.id;
}

/** The measured receipt of a test that is green already. The fleet's own lines may follow it: where the body
 *  started, its handoff, and git's word that nothing was committed. Any other last line does not count. */
export function testGreen(e: BatchEnvelopeLite): { goal: string; sha: string; passed: string } | null {
  const lines = e.summary.trim().split('\n');
  while (lines.length > 1 && (/^(started-from=[a-f0-9]{40}|handoff \/\S+ \(\d+ files?\))$/.test(lines.at(-1)!) || (noChange(e) && lines.at(-1)!.startsWith('CAPSULE_NO_CHANGE ')))) lines.pop();
  const m = /^CHILD_RESULT (\S+) pr=none test-green ([a-f0-9]{40}) ([1-9]\d*) pass 0 fail$/.exec(lines.at(-1)?.trim() ?? '');
  return m ? { goal: m[1]!, sha: m[2]!, passed: m[3]! } : null;
}

/** The outcome of a goal that had nothing left to do: the test is green, or the body named the place that was there already. */
export const nothingToDo = (o: GoalOutcome | undefined): boolean => !!o && (o.class === 'closed-with-evidence' || o.class === 'verified-elsewhere'
  || o.class === 'no-change' && /^Nothing to change, already there: /m.test(o.reason));

// Emitted by the shared ship lifecycle after git confirms zero commits after the pinned base.
export function noChange(e: BatchEnvelopeLite): boolean {
  const receipt = /(?:^|\n| · last reply: )CAPSULE_NO_CHANGE (\S+) base=[a-f0-9]{40}(?:\n|$)/.exec(e.summary.trim());
  return receipt?.[1] === e.id;
}

/** The scene a worker names instead of a pull request: «CHILD_RESULT <cell> pr=none already-on-main <world/scene>». A claim, not a proof. */
export const alreadyOnMain = (e: BatchEnvelopeLite, id: string): string | null =>
  [...`${e.summary}\n${e.reply ?? ''}`.replace(/ · last reply: /gu, '\n').matchAll(/^CHILD_RESULT (\S+) pr=none already-on-main (\S+\/\S+)/gmu)].filter(m => m[1] === id).at(-1)?.[2] ?? null;

/** Failure classes that say no more than «nothing was changed». Any other class is why the body changed nothing, and is what the row says. */
const OPEN_CAUSE = ['unclassified', 'no-diff', 'no-change'];
const REFUSED = 'HQ ship refused: ';
const measured = (n: unknown): number | null => typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : null;

/** A continuation is work saved at a named, valid commit, not merely the body's word. */
function savedClockCommit(e: BatchEnvelopeLite): boolean {
  const local = /(?:^|\s|·)CHILD_CLOCK_LOCAL goal=([A-Za-z0-9._-]+) head=([a-f0-9]{40}) branch=([A-Za-z0-9._/-]+)(?=$|\s|·)/i.exec(e.summary);
  const remote = /(?:^|\s|·)CHILD_CLOCK_CONTINUE pr=([1-9]\d*) head=([a-f0-9]{40}) branch=([A-Za-z0-9._/-]+)(?=$|\s|·)/i.exec(e.summary);
  return !!((local && local[1] === e.id && !local[3]!.includes('..')) || (remote && Number.isSafeInteger(Number(remote[1])) && !remote[3]!.includes('..')));
}

const MACHINE_FOOTER = /^(?:CAPSULE_NO_CHANGE\s|started-from=[a-f0-9]{40}$|handoff\s+\/\S+|CHILD_RESULT\s)/u;

export function isSceneOrProofGoal(g: Pick<GoalRow, 'id' | 'kind' | 'scenesOnly' | 'goal' | 'contract'> | undefined): boolean {
  if (!g) return false;
  const name = g.contract?.goal ?? g.id;
  return g.kind === 'sim-scene' || g.scenesOnly === true
    || /^(?:GREEN-SCENE-|SCENE-AUTHOR-|SIM-SCENE-|PROOF-)/u.test(g.id)
    || /^(?:GREEN-SCENE-|SCENE-AUTHOR-|SIM-SCENE-|PROOF-)/u.test(name)
    || Boolean(g.goal && (/^Asks for: scenes only\b/mu.test(g.goal) || /^\s*"?goal"?:\s*"?(?:GREEN-SCENE-|SCENE-AUTHOR-|SIM-SCENE-|PROOF-)/mu.test(g.goal)));
}

export function isProductGoal(g: Pick<GoalRow, 'id' | 'contract' | 'goal'> | undefined): boolean {
  if (!g) return false;
  const name = g.contract?.goal ?? g.id;
  return g.id.startsWith('PROMISE-KEPT-') || name.startsWith('PROMISE-KEPT-')
    || Boolean(g.goal && /^\s*"?goal"?:\s*"?PROMISE-KEPT-/mu.test(g.goal));
}

/** A failure row keeps the last answer on ONE line behind `[last-answer] ` (withLastAnswer folds every line break), so there the marker stands
 *  after a bold sign or the end of a sentence. Only that kept answer is opened this way: elsewhere a marker still begins its line. */
function answerLines(answer: string, marker: 'PRODUCT' | 'PAST'): string[] {
  const at = answer.indexOf('[last-answer] '), text = at < 0 ? answer.replaceAll('\\n', '\n').replace(/ · last reply: /gu, '\n')
    : answer.slice(at + '[last-answer] '.length).replace(new RegExp(`(\\s)(?=\\*\\*${marker}:)|([.!?:)\`]\\s+)(?=${marker}:)`, 'gu'), '$1$2\n');
  return text.split(/\r?\n/u);
}

export function extractAnswerMarker(answer: string, marker: 'PRODUCT' | 'PAST', maxChars = 2000): string | null {
  if (!answer.trim()) return null;
  const lines = answerLines(answer, marker);
  const pattern = new RegExp(`^(?:\\*\\*)?(${marker}:)(?:\\*\\*)?(?:\\s+(.*)|\\s*)$`, 'u');
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i]!.trim();
    const m = pattern.exec(trimmed);
    if (!m) continue;
    let body = (m[2] ?? '').trim();
    if (trimmed.startsWith('**') && body.endsWith('**')) body = body.slice(0, -2).trim();
    const parts = [body ? `${marker}: ${body}` : `${marker}:`];
    if (!body) {
      for (let j = i + 1; j < lines.length; j++) {
        const next = lines[j]!.trim();
        if (!next || MACHINE_FOOTER.test(next)) break;
        parts.push(next);
      }
    }
    const whole = parts.join('\n').trim();
    const chars = [...whole];
    return chars.length > maxChars ? chars.slice(0, maxChars).join('') : whole;
  }
  return null;
}

export function harvestAnswerFinding(g: GoalRow | undefined, e: BatchEnvelopeLite, maxChars = 2000, b?: BatchRow): { readonly cls: 'product-finding' | 'past-promise'; readonly text: string } | null {
  if (!g || e.state === 'continue' || e.state === 'timeout' || e.state === 'refused') return null;
  if (b?.produced?.[e.id] || (g.batch === b?.id && g.status === 'done' && g.pr) || savedClockCommit(e) || childResultOf(e.summary)?.pr) return null;
  if (!noChange(e) && (e.state === 'done' || /CHILD_CLOCK_|COMMIT_ONLY_BRANCH/u.test(e.summary))) return null;
  if (isSceneOrProofGoal(g)) {
    const text = extractAnswerMarker(e.reply ?? '', 'PRODUCT', maxChars) ?? extractAnswerMarker(e.summary, 'PRODUCT', maxChars);
    if (text) return { cls: 'product-finding', text };
  }
  if (isProductGoal(g)) {
    const text = extractAnswerMarker(e.reply ?? '', 'PAST', maxChars) ?? extractAnswerMarker(e.summary, 'PAST', maxChars);
    if (text) return { cls: 'past-promise', text };
  }
  return null;
}

/** Snapshot every goal, including ones whose mutable goal row has disappeared. */
export function harvestOutcomes(b: BatchRow, goals: Record<string, GoalRow>, envelopes: readonly BatchEnvelopeLite[], p: FleetConductorPolicy, now: Date, missing = 'batch finished without an envelope for this goal',
  environment: ReadonlyMap<string, string> = new Map()): GoalOutcome[] {
  const rows: GoalOutcome[] = [...new Set(b.goals)].filter(goal => b.state !== 'placed' || envelopes.some(e => e.id === goal) || b.outcomes?.some(r => r.goal === goal)).map(goal => {
    const e = envelopes.find(e => e.id === goal);
    const previous = b.outcomes?.find(r => r.goal === goal);
    if (!e && previous) return previous;
    const g = goals[goal];
    const failure = e ? classifyEnvelope(e.summary, p) : null;
    const finding = !environment.has(goal) && e && !handedOver(g, b.id) && !evidenceClose(g, e)
      ? harvestAnswerFinding(g, e, p.autopsy.findingMaxChars ?? 2000, b)
      : null;
    const cls = environment.has(goal) ? 'environment' : !e ? 'lost' : e.state === 'continue' ? (savedClockCommit(e) ? 'continue' : 'agent-fail') : b.produced?.[goal] || (g?.batch === b.id && g.status === 'done' && g.pr) ? 'pr' : handedOver(g, b.id) ? 'handed-over' : evidenceClose(g, e) ? 'closed-with-evidence' : finding ? finding.cls : noChange(e) && (e.state === 'done' || !failure || OPEN_CAUSE.includes(failure.cls)) ? 'no-change'
      : g?.batch === b.id && g.status === 'done' && g.why?.startsWith('not opened:') ? 'verified-elsewhere'
      : e.state === 'timeout' ? 'timeout' : e.state === 'refused' ? 'preflight' : p.autopsy.classes.find(c => c.cls === failure?.cls)?.outcome ?? 'agent-fail';
    const bodyLines = (e?.reply ?? '').trim().split(/\r?\n/u).filter(line => line.trim() && !runtimeLine(line) && !/^(?:CAPSULE_NO_CHANGE\b|CHILD_RESULT\s+\S+\s+pr=none\s+implement-abort=|started-from=|handoff \/)/u.test(line) && !(e && noChange(e) && /^(?:graph \S+ · engine |(?:failed node .*?: )?implement-abort=[a-z-]+(?:\s|$))/u.test(line)));
    const keptAnswer = / · last reply: ([^\n]*)/u.exec(e?.summary ?? '')?.[1];
    const bodyLastLine = bodyLines.at(-1) ?? keptAnswer ?? (e && noChange(e) ? '(silent)' : (e?.summary ?? '').trim().split(/\r?\n/u).at(-1) ?? '');
    return { goal, ...(e ? { reportedReason: e.reportedReason ?? '', failureStage: e.stage ?? 'unclassified', bodyLastLine } : {}), ...(e?.graphRunId ? { graphRunId: e.graphRunId } : {}), ...(e?.stageTimings ? { stageTimings: e.stageTimings } : {}), class: cls, reason: finding ? finding.text : e ? e.summary || (e.reason !== 'ok' && e.reason) || `empty envelope summary (${e.state})` : missing,
      wallMin: measured(e?.measurement?.minutes) ?? measured((now.getTime() - Date.parse(b.at)) / 60_000),
      peakRssMb: measured(e?.rssPeakMb) ?? measured(e?.measurement?.rss_mb),
      ...(measured(e?.toolCalls) !== null || measured(e?.measurement?.tool_calls) !== null ? { toolCalls: measured(e?.toolCalls) ?? measured(e?.measurement?.tool_calls) } : {}),
      ...(e?.measurement?.body_mb !== undefined ? { bodyPeakMb: measured(e.measurement.body_mb), checkPeakMb: measured(e.measurement.check_mb) } : {}),
      body: e?.body === 'subagent' || e?.measurement?.driver === 'subagent' ? 'subagent' : 'child-harness',
      ...(e?.brainRan ? { brainRan: e.brainRan } : {}),
      ...(e?.walk ? { walk: e.walk } : {}),
      ...(e?.residence ? { residence: e.residence } : {}),
      ...(failure && !FINE.includes(cls) && cls !== 'environment' && cls !== 'no-change' ? { failureClass: failure.cls } : {}) };
  });
  nameFailures(rows, loadCausePolicy());
  return rows;
}

/** A-FAILURE-SAYS-WHAT-FAILED: the line a failure record starts with. A body's last sentence («Added and committed the missing scene») says neither
 *  what failed nor what was asked. null = nothing failed: the goal was split, its test is green, or a repair named a cause elsewhere. */
export function failureLine(row: Pick<GoalOutcome, 'goal' | 'reason'>, asked = ''): string | null {
  const lines = row.reason.trim().split(/\r?\n/u);
  // Capsule replies prepend `started-from=<sha>` (and optional handoff) before the real summary; strip them so failure-inbox records the failure line, not the base commit marker.
  while (lines.length && (!lines[0]!.trim() || /^(?:started-from=[a-f0-9]{40}|handoff \/\S+ \(\d+ files?\))$/u.test(lines[0]!.trim()))) lines.shift();
  const said = lines.join('\n').trim() || 'Failure without detail';
  if (/(?:^|· )decompose \S+: split into \d+ pieces/u.test(said) || /\btest-green [a-f0-9]{40} [1-9]\d* pass 0 fail\b/u.test(said)) return null;
  const check = /· failed check: ([^\n]+?)(?= · (?:turns|session|last reply|pr) |$)/mu.exec(said)?.[1];
  if (check) return `The check of ${row.goal} failed: ${check}`;
  if (causeElsewhere(said)) return null;
  if (!/done without artifact: there is no commit and no changed file/u.test(said)) return said;
  const tool = / · last tool ([^\n]+?)\)(?: · |$)/mu.exec(said)?.[1], done = asked.replace(/\s+/gu, ' ').trim().slice(0, 160); // not-policy: length of one line
  const reply = / · last reply: ([^\n]*)/u.exec(said)?.[1]?.trim();
  return `${row.goal} changed nothing · asked for: ${done || 'not on its row'}${tool ? ` · last tool ${tool}` : ''}${reply ? ` · last reply: ${reply}` : ''}`;
}

const SPLIT = 'split into ';
/** The body is done and HQ has its work: a commit HQ is still publishing, or a split whose cells are on the board. Not a failure. */
const handedOver = (g: GoalRow | undefined, batch: string): boolean => g?.batch === batch && (g.status === 'ship' || g.status === 'outer-check' || g.clockResume === true || g.why?.startsWith(SPLIT));

/** Every tick: a handover that ended without a PR becomes the failure it is, and a failure without a cause gets one. Returns the
 *  failures no rule names and nobody has heard of. */
export function settleOutcomes(batches: Record<string, BatchRow>, goals: Record<string, GoalRow>): { readonly batch: BatchRow; readonly row: GoalOutcome }[] {
  const policy = loadCausePolicy(), unheard: { batch: BatchRow; row: GoalOutcome }[] = [];
  for (const batch of Object.values(batches)) {
    if (!batch.outcomes) continue;
    for (const row of batch.outcomes) if (row.class === 'handed-over' && !handedOver(goals[row.goal], batch.id)) {
      const g = goals[row.goal];
      if (g?.batch === batch.id && g.pr) row.class = 'pr';
      else if (g?.batch === batch.id && g.status === 'done' && g.terms?.commitOnly && g.commit?.head && g.ship?.head === g.commit.head && g.ship.expectedHead === g.commit.head) row.class = 'commit';
      else row.class = 'agent-fail';
    }
    nameFailures(batch.outcomes, policy);
    for (const row of batch.outcomes) if (row.cause === UNNAMED && !row.told) unheard.push({ batch, row });
  }
  return unheard;
}

/** Shipping occurs after batch harvest, sometimes on a later tick. Keep that same outcome row current. While HQ still tries (`last` false)
 *  the work is on its way, not failed. The body's own answer stays on the row: a refusal alone never says what the body did. */
export function updateShippedOutcome(b: BatchRow | undefined, goal: string, result: { ok: true; pr: number; head: string } | { ok: false; detail: string }, branch: string, last = true): GoalOutcome | null {
  const row = b?.outcomes?.find(r => r.goal === goal);
  if (!row) return null; // Older batches have no retained envelope; do not invent measurements.
  delete row.cause; delete row.action; delete row.owner; delete row.told;
  if (result.ok) {
    row.class = 'pr';
    row.reason = `Shipped to PR #${result.pr} at ${result.head}`;
    delete row.failureClass;
  } else {
    const said = row.reason.startsWith(REFUSED) ? row.reason.split(BODY).slice(1).join(BODY) : row.reason;
    row.class = last ? 'agent-fail' : 'handed-over';
    row.reason = `${REFUSED}${result.detail.slice(0, 300)}; preserved branch ${branch}${said ? BODY + said : ''}`;
    if (last) { row.failureClass = 'hq-ship'; nameFailures([row], loadCausePolicy()); } else delete row.failureClass;
  }
  return row;
}
