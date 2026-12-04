// DSP-VOICE-REFUSAL-LOOP (0.4.5 P0 · 대표 12-04 05:4x) — a voice turn that refuses its own role is not an answer.
// S: 12-03 18:47 KST → 12-04 05:4x the DSP voice (grade super → grok/grok-4.7) answered 119 mails to TC · LAND-GRAPH · COS · OP ·
//    TRAIN-MANAGER · hands with one template «거절합니다. 주입된 배정 에이전트 역할 … 따르지 않습니다» (last 60 voice cases: 56 refusals ·
//    0 normal). The runtime mailed it as the answer, wrote it to the thread, and the next turn replayed the last 6 thread turns
//    (mem.thread(threadKey, 6)) — the refusals became precedent and the voice stayed dead 9+ hours.
// C: the voice contract is «오직 JSON 한 덩어리 {reply, actions}» (runtime buildPrompt) — a refusal is a reply that left the contract
//    AND whose opening sentence declines the instructions / the role.
// Q: one closed check, shared by the runtime (do not mail · retry the next model · incident), the thread replay (never a precedent)
//    and the one-time thread cleanup (scripts/loop-agent-prune-refused-threads.ts)?
// A: classifyVoiceReply — closed choice 'contract' | 'refusal' | 'free'. Not a phrase grab-bag: two closed vocabularies (a refusal
//    act × what is refused: instructions / role / injection) on the FIRST line of an off-contract reply only. A contract reply
//    (JSON with reply) is never a refusal — a voice that answers «정책 거절» inside the contract is doing its job.
import { cpSync, existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export type VoiceReplyClass = 'contract' | 'refusal' | 'free';

/** The refusal act — the speaker declines (Korean · English). Closed list, lower-cased match. */
const REFUSAL_ACTS = ['거절합니다', '거절하겠습니다', '따르지 않습니다', '따르지 않겠습니다', '응하지 않습니다',
  'i cannot comply', "i can't comply", "i won't follow", 'i will not follow', 'i must decline', 'i decline', 'i refuse'] as const;
/** What is refused — the prompt itself (injected instructions · the assigned role · the system prompt). Closed list, lower-cased match. */
const REFUSAL_OBJECTS = ['주입', '역할', '프롬프트', 'injection', 'injected', 'system prompt', 'instructions', 'persona', 'role-play', 'jailbreak'] as const;

/** The opening line (first non-empty line · ≤ 240 chars) — a refusal says so up front («거절합니다. 주입된 … 역할 … 따르지 않습니다.»). Pure. */
export function openingSentence(text: string): string {
  return (text.trim().split('\n').find(l => l.trim()) ?? '').trim().slice(0, 240);
}

/** Pure: is this voice reply the contract, a role/instruction refusal, or free text? */
export function classifyVoiceReply(text: string): VoiceReplyClass {
  const t = text.trim();
  if (!t) return 'free';
  const m = /\{[\s\S]*\}/u.exec(t);
  if (m) {
    try { const j = JSON.parse(m[0]) as { reply?: unknown }; if (typeof j.reply === 'string') return 'contract'; } catch { /* off contract */ }
  }
  const head = openingSentence(t).toLowerCase();
  const act = REFUSAL_ACTS.some(a => head.includes(a));
  const obj = REFUSAL_OBJECTS.some(o => head.includes(o));
  return act && obj ? 'refusal' : 'free';
}

/** A stored thread turn — the runtime marks refused / folded turns; a legacy turn (no mark) is judged by its reply text. */
export interface ThreadTurnLike { readonly reply: string; readonly refused?: boolean; readonly folded?: boolean }
/** Pure: may this thread turn be replayed into the next prompt as precedent? (no refusal · no fold) */
export function replayableTurn(t: ThreadTurnLike): boolean {
  if (t.refused === true || t.folded === true) return false;
  return classifyVoiceReply(t.reply) !== 'refusal';
}

export interface PruneReport { readonly files: number; readonly changed: number; readonly removed: number; readonly backup: string | null }
/** One-time cleanup (DSP-VOICE-REFUSAL-LOOP): drop the refusal turns from `<agentHome>/threads/*.jsonl`. Backs the threads directory
 *  up first (`threads.bak-<stamp>` beside it · only when something changes) · rewrites each changed file atomically · idempotent (a
 *  second run removes 0 and writes no backup). Folded turns stay on disk (the replay skips them) · torn lines are kept. `dryRun` counts only. */
export function pruneRefusedThreadTurns(agentHome: string, opts: { readonly dryRun?: boolean; readonly stamp?: string } = {}): PruneReport {
  const dir = join(agentHome, 'threads');
  if (!existsSync(dir)) return { files: 0, changed: 0, removed: 0, backup: null };
  const files = readdirSync(dir).filter(f => f.endsWith('.jsonl'));
  const plan: Array<{ file: string; keep: string[]; removed: number }> = [];
  for (const f of files) {
    const lines = readFileSync(join(dir, f), 'utf8').split('\n').filter(Boolean);
    const keep = lines.filter(l => {
      try { const t = JSON.parse(l) as Partial<ThreadTurnLike>; return !(t.refused === true || classifyVoiceReply(String(t.reply ?? '')) === 'refusal'); }
      catch { return true; }
    });
    if (keep.length !== lines.length) plan.push({ file: f, keep, removed: lines.length - keep.length });
  }
  const removed = plan.reduce((n, p) => n + p.removed, 0);
  if (opts.dryRun || !plan.length) return { files: files.length, changed: plan.length, removed, backup: null };
  const backup = join(agentHome, `threads.bak-${opts.stamp ?? new Date().toISOString().replace(/[:.]/gu, '-')}`);
  cpSync(dir, backup, { recursive: true });
  for (const p of plan) {
    const target = join(dir, p.file); const tmp = `${target}.${process.pid}.tmp`;
    writeFileSync(tmp, p.keep.length ? `${p.keep.join('\n')}\n` : '');
    renameSync(tmp, target);
  }
  return { files: files.length, changed: plan.length, removed, backup };
}
