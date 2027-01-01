// Pacing policy for carrying unsent words to the computer that owns the chat.
// Long enough to avoid a request per keystroke; leaving the page flushes immediately.
export const CHAT_DRAFT_SAVE_PAUSE_MS = 1_500;
