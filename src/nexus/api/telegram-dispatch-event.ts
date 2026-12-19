import type { TelegramEvent } from "../../workflow-runtime/triggers/telegram-source.js";

/** `{ event: TelegramEvent }` 만 받는다 — 모르는 kind·빈 칸은 400. */
export function parseTelegramDispatchEvent(
  body: unknown,
): TelegramEvent | null {
  if (!body || typeof body !== "object") return null;
  const e = (body as { event?: unknown }).event;
  if (!e || typeof e !== "object") return null;
  const r = e as Record<string, unknown>;
  if (
    r.kind !== "message" &&
    r.kind !== "command" &&
    r.kind !== "callback_query"
  )
    return null;
  if (
    typeof r.chat !== "string" ||
    typeof r.user !== "string" ||
    typeof r.body !== "string"
  )
    return null;
  if (r.command !== undefined && typeof r.command !== "string") return null;
  return {
    kind: r.kind,
    chat: r.chat,
    user: r.user,
    body: r.body,
    ...(typeof r.command === "string" ? { command: r.command } : {}),
    ...(r.raw !== undefined ? { raw: r.raw } : {}),
  };
}
