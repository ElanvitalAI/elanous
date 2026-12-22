/** Pending WEAVE-PERCEIVE-AV-ADAPTER integration. This boundary never opens credentials or pays.
 * Replace the default only with the adapter's metered entry point (vault handles, shared monthly ledger,
 * pre-call reservation, per-call token/cost receipt, subscription CLI frame-only fallback).
 * COMPAT(perceive-av-contract) · introduced: 2026-12-21 · remove: upstream adapter contract lands.
 */
export interface AvEvent {
  kind: 'slide' | 'speaker' | 'speech';
  startSec: number;
  endSec: number;
  speaker?: string;
  text: string;
  language?: string;
}
export interface AvResult {
  node: 'perceive.av';
  mode: 'audio-video' | 'frame-only' | 'handoff';
  reason?: 'monthly-cap-exceeded' | 'key-missing' | 'adapter-unavailable';
  events: AvEvent[];
}
export type PerceiveAv = (request: {
  recording: string; consent: 'own' | 'consenting'; durationSec: number; language: 'ko';
}) => Promise<AvResult>;
export const perceiveAv: PerceiveAv = async () => ({
  node: 'perceive.av', mode: 'handoff', reason: 'adapter-unavailable', events: [],
});
