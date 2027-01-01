// How much of a subscription is left before an evening with guests, and whether that is enough. Percentages only; which login it is stays a name.
import type { RateWindow, UsageSnapshot } from '../budget/types.js';
import { GUEST_EVENING_NEEDS as NEEDS } from '../kit/resource-facts/defaults.js';

const NAMES = { session: '5시간', weekly: '이번 주', monthly: '이번 달' } as const;
export interface BrainRoom { readonly account?: string; /** The company says: nothing more until the window ends. */ readonly spent?: boolean; readonly windows: readonly Pick<RateWindow, 'kind' | 'remainingPercent' | 'model'>[] }
export type AskRoom = (brain: string) => Promise<BrainRoom | undefined>;

/** The company's own word about this login now. A brain that has no such meter (an own model, a key) answers undefined. */
export const roomLeft: AskRoom = async (brain) => {
  let account: string | undefined, usage: UsageSnapshot;
  if (brain === 'grok') usage = await (await import('../budget/fetchers/grok.js')).createGrokFetcher().fetch();
  else if (brain === 'openai-codex') {
    const { resolveCodexAccountForRun } = await import('../oauth/codex-account-store.js'), login = resolveCodexAccountForRun(process.env, { observeOnly: true }); account = login.name;
    usage = await (await import('../budget/fetchers/codex.js')).createCodexFetcher({ codexHome: login.home }).fetch();
  } else return undefined;
  return { ...(account ? { account } : {}), ...(usage.rateLimitReached ? { spent: true } : {}), windows: usage.windows };
};

/** undefined: this brain has no meter. null: it has one and nobody could read it. */
export function roomLine(brain: string, room: BrainRoom | undefined | null): { readonly id: string; readonly ok: boolean; readonly text: string } {
  const id = `room:${brain}`, windows = (room?.windows ?? []).filter((w) => w.model === undefined), who = room?.account ? `${brain} (${room.account})` : brain;
  if (room === undefined) return { id, ok: true, text: `${brain}: 남은 양을 재는 눈금이 없음` };
  if (!windows.length) return { id, ok: false, text: `${brain}: 구독이 얼마나 남았는지 확인하지 못함. 고칠 것: AI 회사 화면에서 직접 보세요.` };
  if (room?.spent) return { id, ok: false, text: `${who}: 다 씀. 지금은 답하지 않습니다. 고칠 것: 다른 로그인을 쓰세요.` };
  const left = windows.map((w) => `${NAMES[w.kind]} ${Math.floor(w.remainingPercent)}%`).join(', '), short = windows.filter((w) => w.remainingPercent < NEEDS[w.kind]);
  return { id, ok: !short.length, text: short.length ? `${who}: 저녁을 보내기에 너무 적게 남음 (${left}). ${short.map((w) => `${NAMES[w.kind]} ${NEEDS[w.kind]}%`).join(', ')} 넘게 필요. 고칠 것: 다른 로그인을 쓰세요.` : `${who}: 남은 양 ${left}` };
}
