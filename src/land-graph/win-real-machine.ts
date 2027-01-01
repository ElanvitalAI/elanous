// Windows real-machine policy is intentionally kept as a small compatibility facade.
// Receipt storage and carry decisions live in win-real-machine-store.ts so policy changes
// and machine-evidence changes no longer require editing the same module.
export { winPolicy } from './win-real-machine-policy.js';
export { winPatchReader, winStore } from './win-real-machine-store.js';
export type { WinDecision } from './win-real-machine-store.js';
