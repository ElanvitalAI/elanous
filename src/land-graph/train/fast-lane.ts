import type { Car, LandTrainPolicy } from './plan.js';

export const FAST_CHECKS = 'focused+changed-tsc+fast-ratchets+build-smoke';

export function heavyReason(files: Car['files'], policy: LandTrainPolicy, cut: boolean) {
  if (!files?.length) return 'unknown-files';
  if (cut && files.some(file => policy.releaseCriticalPaths?.some(path => path.test(file)))) return 'release-cut';
  const { security4Hits } = require('../../judge-butler/done-when.js') as typeof import('../../judge-butler/done-when.js');
  if (security4Hits(files).length) return 'security-4';
  const migration = policy.destructiveMigration;
  if (!migration || files.some(file => migration.test(file))) return 'destructive-migration';
  return null;
}

export function inCut(root: string, now: Date) {
  const { releaseFacts } = require('../../loops/trigger-facts.js') as typeof import('../../loops/trigger-facts.js');
  const facts = releaseFacts(root, now);
  return facts['release.graph.state'] === 'cut' ||
    (!facts['release.published'] && !facts['release.aborted'] &&
      Date.parse(String(facts['release.cutAt'])) <= now.getTime());
}
