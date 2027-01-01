// CHATS-DRAFT-FOLLOWS — how the words a person has not sent yet follow to their next device. The computer of the chat keeps one draft of it; each
// device remembers what it saw there last. A box the person did not touch since then takes what is new. A box with words of its own is never
// overwritten: the other words are offered. Nothing is ever sent by this. No React and no browser here: the page and the scene both use it.
export const DEVICE_NAMES = ['iPhone', 'iPad', 'Android', 'Mac', 'Windows', 'Linux'] as const;
export type DeviceName = (typeof DEVICE_NAMES)[number];
/** Longer words stay on their device: a page that is being closed can send no more than 64 KB, and a Korean letter takes three bytes. */
export const DRAFT_MAX_CHARS = 16_000; // not-policy: the browser's own limit for a request that outlives the page

export interface ChatDraft {
  readonly text: string;
  /** When it was written (ms, clock of the chat's computer). */
  readonly at: number;
  readonly device: DeviceName | null;
  readonly rev: number;
}
/** `kept: false`: another device was faster, `draft` is what stands there · `here: false`: that computer has no such chat yet. */
export interface DraftAnswer { readonly here: boolean; readonly kept: boolean; readonly draft: ChatDraft | null }
export interface SeenDraft { readonly text: string; readonly rev: number }
/** What the line over the box says: words that came from another device, or words of another device that are offered. */
export type DraftNews = { readonly kind: 'came' | 'offered'; readonly draft: ChatDraft } | null;

export const draftPath = (chat: string): string => `/v1/sessions/store/${encodeURIComponent(chat)}/continuity`;
export function deviceName(nav: { readonly userAgent: string; readonly maxTouchPoints?: number }): DeviceName | null {
  const { userAgent: agent } = nav;
  return /iPhone|iPod/.test(agent) ? 'iPhone' : /iPad/.test(agent) || (/Macintosh/.test(agent) && (nav.maxTouchPoints ?? 0) > 1) ? 'iPad'
    : /Android/.test(agent) ? 'Android' : /Macintosh/.test(agent) ? 'Mac' : /Windows/.test(agent) ? 'Windows' : /Linux/.test(agent) ? 'Linux' : null;
}
/** What a device wants to write; null = no such request. */
export function parseDraft(body: unknown, now: number): ChatDraft | null {
  const said = (body ?? null) as Partial<Record<keyof ChatDraft, unknown>> | null;
  if (!said || typeof said.text !== 'string' || said.text.length > DRAFT_MAX_CHARS || !Number.isInteger(said.rev) || (said.rev as number) < 0) return null;
  return { text: said.text, at: now, rev: said.rev as number, device: DEVICE_NAMES.find((name) => name === said.device) ?? null };
}

export interface DraftBox {
  readonly read: () => string;
  readonly write: (text: string) => void;
}
export interface DraftPorts {
  readonly ask: (init?: { readonly body: { text: string; rev: number; device: DeviceName | null }; readonly leaving: boolean }) => Promise<DraftAnswer | null>;
  readonly device: DeviceName | null;
  readonly box: DraftBox;
  /** What this device saw last at the chat's computer; kept on the device. */
  readonly seen: () => SeenDraft | null;
  readonly remember: (seen: SeenDraft) => void;
  readonly say: (news: DraftNews) => void;
}

/** One chat on one device. */
export function draftFollower(ports: DraftPorts) {
  let offered: ChatDraft | null = null, over = false, asking = false, again = false;
  // In this page's own memory: a second page of the same device has another box, and must not take that one's words for old ones.
  let last: SeenDraft = ports.seen() ?? { text: '', rev: 0 };
  const seen = (): SeenDraft => last, remember = (now: SeenDraft): void => { last = now; ports.remember(now); };
  const tell = (news: DraftNews): void => { offered = news?.kind === 'offered' ? news.draft : null; ports.say(news); };

  const settle = (draft: ChatDraft | null): void => {
    const box = ports.box.read(), before = seen();
    const now = { text: draft?.text ?? '', rev: draft?.rev ?? 0 };
    if (now.rev === before.rev && now.text === before.text) return;
    if (draft && now.text && ![box, before.text].includes(now.text) && box !== before.text) { tell({ kind: 'offered', draft }); return; } // not «seen» until the person says what to do
    remember(now);
    if (draft && now.text !== box && box === before.text) { ports.box.write(now.text); tell(now.text ? { kind: 'came', draft } : null); }
  };
  /** The box goes to the chat's computer, unless it stands there already or the person has not said yet what to do with the other words. */
  const put = async (leaving = false): Promise<void> => {
    if (over || offered) return;
    if (asking) { again = true; return; }
    const text = ports.box.read(), { text: there, rev } = seen();
    if (text === there || text.length > DRAFT_MAX_CHARS) return;
    asking = true;
    const answer = await ports.ask({ body: { text, rev, device: ports.device }, leaving }).catch(() => null);
    asking = false;
    if (over || !answer?.here) return;
    if (answer.kept) remember({ text, rev: answer.draft?.rev ?? rev + 1 }); else { settle(answer.draft); again = true; }
    if (again) { again = false; await put(); }
  };
  return {
    /** The chat came in sight, or the person came back to it. */
    look: async (): Promise<void> => {
      const answer = await ports.ask().catch(() => null);
      if (over || asking || !answer?.here) return;
      settle(answer.draft);
      await put();
    },
    put,
    /** The offered words into the box, in place of its own. */
    take: (): void => { if (offered) { const { text, rev } = offered; remember({ text, rev }); tell(null); ports.box.write(text); } },
    /** Clear the restored words only if the person has not edited them since they arrived. */
    clear: (): void => { tell(null); ports.box.write(''); void put(); },
    /** The line goes; the words in the box stay and count from now on. */
    close: (): void => { if (offered) remember({ text: offered.text, rev: offered.rev }); tell(null); void put(); },
    end: (): void => { void put(true); over = true; },
  };
}
