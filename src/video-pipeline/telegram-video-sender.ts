import { readFileSync } from 'node:fs';

export type TelegramFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export interface TelegramVideoSenderOptions {
  apiBase: string;
  token: string;
  chatId: string | number;
  fetchImpl?: TelegramFetch;
  protectContent?: boolean;
}

/** Wire Telegram delivery into the production graph state when recipient and token are present. */
export function configureTelegramVideoDelivery(
  state: Record<string, unknown>,
  graphId: string,
  env: Partial<Pick<NodeJS.ProcessEnv, 'TELEGRAM_API_BASE' | 'TELEGRAM_BOT_TOKEN'>>,
  fetchImpl?: TelegramFetch,
): boolean {
  const chatId = state.telegram_chat_id;
  const token = env.TELEGRAM_BOT_TOKEN?.trim();
  if (graphId !== 'explainer-line' || (typeof chatId !== 'string' && typeof chatId !== 'number') || !token) return false;
  state.sendTelegramVideo = createTelegramVideoSender({
    apiBase: env.TELEGRAM_API_BASE ?? 'https://api.telegram.org', token, chatId, fetchImpl,
  });
  return true;
}

/** Build the production sendVideo callback used by explainer-line delivery. */
export function createTelegramVideoSender(options: TelegramVideoSenderOptions): (file: string, briefing: unknown) => Promise<string> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const apiBase = options.apiBase.replace(/\/$/, '');
  return async (file, briefing) => {
    const form = new FormData();
    form.set('chat_id', String(options.chatId));
    if (options.protectContent) form.set('protect_content', 'true');
    form.set('video', new Blob([readFileSync(file)], { type: 'video/mp4' }), 'briefing.mp4');
    const title = briefing && typeof briefing === 'object' && 'title' in briefing
      ? String((briefing as { title: unknown }).title)
      : '60초 브리핑 영상';
    form.set('caption', title);
    const response = await fetchImpl(`${apiBase}/bot${options.token}/sendVideo`, { method: 'POST', body: form });
    const payload = await response.json() as { ok?: boolean; result?: { message_id?: number | string }; description?: string };
    if (!response.ok || payload.ok !== true || payload.result?.message_id === undefined) {
      throw new Error(`Telegram sendVideo failed: ${payload.description ?? `HTTP ${response.status}`}`);
    }
    return String(payload.result.message_id);
  };
}

function privateDestination(env: NodeJS.ProcessEnv) {
  const { TELEGRAM_API_BASE: base, TELEGRAM_OP_BOT_TOKEN: token, TELEGRAM_OP_CHAT_ID: chat } = env;
  if (!chat || !/^[1-9]\d*$/.test(chat) || !token || !base || new URL(base).protocol !== 'https:')
    throw new Error('Private delivery unavailable');
  return { base: base.replace(/\/$/, ''), token, chat };
}

/** Send only to the configured private operator chat. */
export async function sendPrivateMessage(text: string, env: NodeJS.ProcessEnv = process.env, request: TelegramFetch = fetch) {
  const { base, token, chat } = privateDestination(env);
  const response = await request(`${base}/bot${token}/sendMessage`, {
    method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chat, text, protect_content: true, link_preview_options: { is_disabled: true } }),
  });
  if (!response.ok) throw new Error('Private delivery failed');
  const payload = await response.json() as { ok?: boolean; result?: { message_id?: unknown } };
  if (payload.ok !== true || !Number.isSafeInteger(payload.result?.message_id) || Number(payload.result?.message_id) <= 0)
    throw new Error('Private delivery was not confirmed');
}

/** Only the operator's configured private chat. No group, caller-supplied destination or preview fetch. */
export async function sendShowcaseLink(link: string, env: NodeJS.ProcessEnv = process.env, request: TelegramFetch = fetch,
  details?: { title: string; durationSeconds: number; costUsd: number }) {
  if (new URL(link).protocol !== 'https:') throw new Error('Private delivery unavailable');
  await sendPrivateMessage(details ? `${details.title}\n${details.durationSeconds}s · Review $${details.costUsd.toFixed(2)}\n${link}` : link, env, request);
}

/** Deliver an already-rendered draft to the same private chat as showcase messages. */
export async function sendPrivateDraft(file: string, caption: string, env: NodeJS.ProcessEnv = process.env, request: TelegramFetch = fetch) {
  const { base, token, chat } = privateDestination(env);
  try {
    await createTelegramVideoSender({ apiBase: base, token, chatId: chat, fetchImpl: request, protectContent: true })(file, { title: caption });
  } catch { throw new Error('Private delivery failed'); }
}
