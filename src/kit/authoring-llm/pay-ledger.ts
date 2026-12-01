// AUTHORING-PAYS-CREDITS — how each goal-author LLM call paid (대표 12-01 07:5x «저작에 쓰이는 codex 는 credit 을 쓰는 것으로»).
// S: authoring rode the codex subscription windows. C: once it pays by credits, «did today's authoring really stay off the
// windows?» needs an answer without reading logs. Q: where is that counted? A: one JSONL row per authoring call under
// <state>/authoring-pay/<KST day>.jsonl (pay = credit · acp · subscription · account) — `eln usage` prints «오늘 저작».
// 세 얼굴: 관측 = this ledger ⊕ debug `authoring-llm` event `pay` · 판단 근거 = llm-accounts.yaml uses.authoring ·
//          수복과 인계 = a failed write is only a lost count (never blocks the call).
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { elanousStateRoot } from '../../autopilot/state-paths.js';

export type AuthoringPayRoute = 'credit' | 'acp' | 'subscription';
export interface AuthoringPayRow { readonly at: string; readonly pay: AuthoringPayRoute; readonly account: string | null; readonly role: string; readonly phase: string | null }

/** The operator day (KST) of a moment — the day `eln usage` calls «오늘». */
export const operatorDay = (ms: number): string => new Date(ms + 9 * 3_600_000).toISOString().slice(0, 10);
export const authoringPayDir = (root = elanousStateRoot()): string => join(root, 'authoring-pay');

export function recordAuthoringPay(row: AuthoringPayRow, dir = authoringPayDir()): void {
  try {
    mkdirSync(dir, { recursive: true });
    appendFileSync(join(dir, `${operatorDay(Date.parse(row.at))}.jsonl`), `${JSON.stringify(row)}\n`);
  } catch { /* a lost count only */ }
}

export interface AuthoringPayDay { readonly day: string; readonly credit: number; readonly acp: number; readonly subscription: number; readonly byAccount: Readonly<Record<string, number>> }

export function readAuthoringPayDay(nowMs = Date.now(), dir = authoringPayDir()): AuthoringPayDay {
  const day = operatorDay(nowMs);
  const out = { day, credit: 0, acp: 0, subscription: 0, byAccount: {} as Record<string, number> };
  const path = join(dir, `${day}.jsonl`);
  if (!existsSync(path)) return out;
  let text = '';
  try { text = readFileSync(path, 'utf8'); } catch { return out; }
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let r: Partial<AuthoringPayRow>;
    try { r = JSON.parse(line) as Partial<AuthoringPayRow>; } catch { continue; }
    if (r.pay !== 'credit' && r.pay !== 'acp' && r.pay !== 'subscription') continue;
    out[r.pay] += 1;
    if (r.pay === 'credit' && typeof r.account === 'string') out.byAccount[r.account] = (out.byAccount[r.account] ?? 0) + 1;
  }
  return out;
}

/** One line for `eln usage`. */
export function formatAuthoringPayDay(d: AuthoringPayDay): string {
  const per = Object.entries(d.byAccount).map(([a, n]) => `${a} ${n}`).join(' · ');
  return `오늘 저작(${d.day} KST)  크레딧 ${d.credit}회${per ? ` (${per})` : ''} · ACP 폴백 ${d.acp}회 · 구독 ${d.subscription}회`;
}
