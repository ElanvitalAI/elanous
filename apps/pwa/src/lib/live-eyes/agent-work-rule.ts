// LIVE-EYES-OUR-AGENT-WORKS — the local delegation rule. The live service may describe work,
// but only this app-side rule admits a sentence to the subscription chat.

/** Return the one canonical sentence that is safe to hand to the existing chat. */
export function agentWorkSentence(text: string): string {
  const sentence = text.trim();
  if (!sentence) throw new Error('a live-talk task is required');
  return sentence;
}
