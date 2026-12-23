import type { SessionSummary } from '@/lib/sessions-service';

export function conversationTitle(s: SessionSummary, title?: string): string {
  return plainTitle(title) || plainTitle(s.lastMsgPreview?.trim().split(/\r?\n/)[0]) || 'Chat';
}

/** CUSTOMER-REHEARSAL-1208 — a title is plain words: the answer's markdown markers (heading #, quote >, list -, bold/italic
 *  stars and underscores, code ticks) never reach the chat list («이번 주 **R&D …», «# 이번 주 …» on camera). */
export function plainTitle(raw: string | undefined): string {
  return (raw ?? '').trim()
    .replace(/^(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)+/u, '')
    .replace(/(\*\*|__)(?=\S)(.+?)(?<=\S)\1/gu, '$2')
    .replace(/\*\*|__/gu, '')
    .replace(/`([^`]*)`/gu, '$1')
    .trim();
}

export function conversationTime(iso: string, now = Date.now(), korean = false): string {
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return '';
  const minutes = Math.max(0, Math.floor((now - time) / 60_000));
  if (minutes < 1) return korean ? '방금' : 'just now';
  if (minutes < 60) return korean ? `${minutes}분 전` : `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return korean ? `${hours}시간 전` : `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return korean ? `${days}일 전` : `${days}d ago`;
  return new Date(time).toLocaleDateString();
}
