// A chat that works in a browser tab looked its browser tools up again at every message, although it had used them a moment ago.
// While the chat has a tab of the AI open, the few tools for the ordinary work in it are there from the first call. This says which chats do:
// it only remembers what the app answered, permits nothing, and is forgotten with the tab, with a long rest, or with the daemon.
import policy from '../../graphs/policies/desktop-browser-policy.js';

const rules = (policy as { agent: { ready_tools: string[]; task_yes_ms: number } }).agent;
export const readyBrowserTools: ReadonlySet<string> = new Set(rules.ready_tools);

const CHATS = 200; // not-policy: a chat that is forgotten only looks its tools up again
const open = new Map<string, { tabs: Set<number>; at: number }>();

/** After each answer of the desktop app to a chat. */
export function noteChatTab(session: string | undefined, action: string, asked: Record<string, unknown>, answer: Record<string, unknown>, now: number): void {
  if (!session) return;
  const tabs = open.get(session)?.tabs ?? new Set<number>();
  if (answer.ok !== false && action === 'closetab') {
    const gone = [asked.tabId, answer.tabId].find((id) => typeof id === 'number');
    if (typeof gone === 'number') tabs.delete(gone); else tabs.clear();
  } else if (answer.ok !== false && typeof answer.tabId === 'number') tabs.add(answer.tabId);
  open.delete(session);
  if (!tabs.size) return;
  open.set(session, { tabs, at: now });
  if (open.size > CHATS) open.delete(open.keys().next().value!);
}

export function chatHasTab(session: string, now: number): boolean {
  const seen = open.get(session);
  return !!seen && now - seen.at <= rules.task_yes_ms;
}

/** Their schemas are sent with the first call. Not «held»: the person's line did not ask for them, so what else the turn does stays as it is. */
export function withReadyBrowserTools<T extends { name: string }>(specs: readonly T[], session: string, now: number): readonly T[] {
  return chatHasTab(session, now) ? specs.map((spec) => readyBrowserTools.has(spec.name) ? { ...spec, shouldDefer: false } : spec) : specs;
}
