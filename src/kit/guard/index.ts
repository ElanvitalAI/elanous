// kit/guard — GUARDIAN-HOOKS-TO-KIT-GUARD (0.4.3 P2 · canonical beforeCall hook, host-lease policy, and placement guard kit).
// Consolidates `src/guardian/*` into `src/kit/guard/*` so all non-test runtime callers import one kit.
export * from './check.js';
export * from './audit-sink.js';
export * from './host-lease-policy.js';
export * from './host-lease.js';
export * from './placement-shadow.js';
export * from './secret-exposure-scan.js';
export * from './types.js';
