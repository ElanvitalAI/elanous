const required = ['signup-form', 'google-round-trip', 'handle-step', 'handle-claim', 'my-elanous-target',
  'home-status', 'primary-target', 'brand-target', 'device-key-api', 'home-linked', 'app-name-target',
  'api-origin-key-write-refused', 'app-slot', 'webchat-entry', 'webchat-target', 'start-lands', 'first-message',
  'session-cross-account', 'session-logout-reenter', 'session-expired'];

export function missingSignupSteps(steps: readonly { step: string }[]): string[] {
  return required.filter(name => !steps.some(s => s.step === name));
}

/** The prompt handler emits one JSON data line per event. Partial text is not a completed turn. */
export function completedSignupReply(stream: string, sessionId: string): string | undefined {
  if (!sessionId || /^event: error$/m.test(stream)) return;
  const ends = [...stream.matchAll(/^event: turn-end\r?\ndata: (.+)\r?\n\r?\n/gm)];
  if (ends.length !== 1) return;
  try {
    const turn = JSON.parse(ends[0]![1]!);
    if (turn.sessionId === sessionId && turn.stopReason === 'end_turn' && typeof turn.text === 'string') {
      return turn.text.trim() || undefined;
    }
  } catch { return; }
}
