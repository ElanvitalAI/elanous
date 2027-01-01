/** Maximum size of one attachment, shared by the store and its picture intake. */
export const ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024; // not-policy: the store's own limit as before, moved here so the page reads the same number

/** Where a file came from. Pictures pasted into a terminal lie in a folder of their own and are kept for a shorter time than what a
 *  person attaches to a chat; the file's name says nothing about it. */
export type AttachmentOrigin = 'terminal';
/** What was attached and never sent, or whose chat was deleted before this rule, lies in the store for this long. */
export const UNUSED_ATTACHMENT_KEPT_MS = 30 * 24 * 60 * 60 * 1000; // not-policy: the 30 days the store has promised since May, now really kept
export const TERMINAL_PASTE_KEPT_MS = 7 * 24 * 60 * 60 * 1000; // not-policy: the CEO's decision of 12-28, one week
