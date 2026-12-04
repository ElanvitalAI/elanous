// Leaf module (no imports) — the ✋ NEED HUMAN actions, re-exported by hand-raise-ladder.ts (CHAIN-CUT-HAND-RAISE-LADDER).

export type HandAction = 'resolve' | 'reject' | 'escalate';
export const HAND_ACTIONS: readonly HandAction[] = ['resolve', 'reject', 'escalate'];
