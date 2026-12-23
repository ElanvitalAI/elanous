/** The one window an approval covers. The start time tells a restarted app from the approved one when Windows reuses a pid.
 * The title stays in memory: it can hold a file name. */
export interface ApprovedWindow { readonly hwnd: string; readonly pid: number; readonly startedAt: string; readonly title: string }
/** A leading «*» only says the document has unsaved changes. Tabs share a window, so the title is part of its identity. */
export const sameWindow = (a: ApprovedWindow, b: ApprovedWindow) => a.hwnd === b.hwnd && a.pid === b.pid && a.startedAt === b.startedAt
  && a.title.replace(/^\*/, '') === b.title.replace(/^\*/, '');
/** A window without a start time or a readable title cannot be named on the card, so it cannot be approved. */
export const readWindow = (reply: Record<string, unknown>): ApprovedWindow | { readonly error: string } => typeof reply.error === 'string' ? { error: reply.error }
  : typeof reply.hwnd === 'string' && typeof reply.pid === 'number' && typeof reply.startedAt === 'string' && reply.startedAt && typeof reply.title === 'string' && reply.title.trim()
    ? { hwnd: reply.hwnd, pid: reply.pid, startedAt: reply.startedAt, title: reply.title } : { error: 'window_unreadable' };
