import { requireReachCheck, type OpsRegistry } from './index.js';

/** Check new rows and both sides of the launch/runtime boundary using the shared reach rule. */
export function checkOpsValueReach(registry: OpsRegistry, baselineKeys: readonly string[], launchKeys: readonly string[], runtimeKeys: readonly string[]): void {
  const baseline = new Set(baselineKeys);
  requireReachCheck(registry, { ...registry, keys: registry.keys.filter(row => baseline.has(row.pattern)) }, launchKeys, runtimeKeys);
}
