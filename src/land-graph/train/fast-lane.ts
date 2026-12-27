import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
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

/** SYSTEM-LANDS-THROUGH-THE-CUT (12-25 04:06: no landing of the system from the cut until the publication, every night two hours). Only the time a cut
 *  commit is being made counts: each open release whose cut has begun and is not there yet, for `maxMs` at most, so a release that never ends holds
 *  nothing. A release file that lands meanwhile could change what is being cut; every other file never waits. A state that cannot be read holds nothing. */
export function releaseCuts(root: string, now: Date, maxMs: number): { cutting: string[]; unread: string[] } {
  const dir = join(root, 'release-graph'), out = { cutting: [] as string[], unread: [] as string[] };
  let versions: string[] = [];
  try { versions = readdirSync(dir).filter(v => /^\d+\.\d+\.\d+$/.test(v)); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') out.unread.push('release-graph'); }
  for (const version of versions) {
    try {
      const run = JSON.parse(readFileSync(join(dir, version, 'state.json'), 'utf8')) as {
        kind?: string; done?: boolean; hardStop?: unknown; clock?: { cutAt?: string }; steps?: Record<string, { status?: string; startedAt?: string; actualAt?: string }> };
      const cut = run.steps?.cut, publish = run.steps?.publish;
      if (run.kind === 'rehearsal' || run.done || run.hardStop || cut?.status === 'done' || publish?.status === 'done' || publish?.actualAt) continue;
      const age = now.getTime() - Date.parse(String(cut?.startedAt ?? run.clock?.cutAt));
      if (age >= 0 && age < maxMs) out.cutting.push(version);
    } catch { out.unread.push(version); }
  }
  return out;
}

export const CUT_WAIT = 'release-cut: its files wait until the cut commit is there';
/** A cut commit is being made now. */
export const inCut = (root: string, now: Date, policy: Pick<LandTrainPolicy, 'cutHoldMaxMs'>): boolean => releaseCuts(root, now, policy.cutHoldMaxMs ?? 0).cutting.length > 0;

/** The names of the conditions that refuse a landing at the merge ([] = it may land). A door that says only yes or no gets `name`. */
export type LandDoor = (() => boolean) & { why?: () => string[] };
export const refusals = (door: LandDoor | undefined, name: string): string[] => !door ? [] : door.why?.() ?? (door() ? [] : [name]);
export const landDoor = (why: () => string[]): LandDoor => Object.assign(() => !why().length, { why });
