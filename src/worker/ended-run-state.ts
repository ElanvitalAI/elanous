// ENDED-RUN-STATE-IS-NO-WORK: what a run of ours writes beside the checkout. git calls it «ignored», and the collector keeps every folder with an
// ignored file, because it may be the only copy of somebody's work. So a finished fleet folder never went: each one holds `log/`, `.elanous/debug`
// and a linked `node_modules`.
// HQ says it with the clean-up, and to rented servers only (host-room.yaml#ended_run_state_host). Not told = every ignored path counts, as before.
import { lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { isOwnDebugLog } from '../kit/reap/worktree-reclaim.js';
import { isLeftoverCopy } from './leftover-copies.js';

export const RUN_STATE_ENV = 'ELANOUS_ENDED_RUN_STATE';
/** The folder the fleet makes for one batch: `fc-<time>-<pid>/tree`. Any other checkout is somebody's. */
const FLEET_COPY = /\/fc-\d{12}-\d+\/tree$/u;
/** Every name a run of ours writes under `.elanous-test`, by its whole path below that folder. A scene's made-up world (`.universe`) is part of the
 *  test and is ours whatever its files are called (test-folders.ts says the same). A name that is not here keeps the folder: a new one is added
 *  by the change that starts to write it. */
const TEST_STATE: readonly RegExp[] = [
  /^sim-world\/seed-\d+-\d{8}T\d{9}Z-\d+\/(?:summary\.json|[\w.@-]+\/(?:walk|verdict)\.json|[\w.@-]+\/(?:seam-calls|events|claims)\.jsonl|\.universe\/.+)$/u, // ux-sim/sim-world
  /^cli-spawn\/\d{8}\.jsonl$/u, // cli/cli-spawn-ledger.ts
  /^res\/reaper\/(?:registry|audit|removed-folders)\.jsonl$/u, // kit/reap
  /^debug\/(?:debug|chat|retention)-\d+(?:\.\d+)*\.log$/u, // debug/log.ts
  /^logs\/logs\.db(?:[.-][\w.-]+)?$/u, // mss/logging: the log of this test instance and what the logger keeps beside it
  /^identity\.json$/u, // mss/identity-store.ts: the made-up name of this test instance
];

/** What our own type check writes beside the checkout under a random name: its list of files and the compiler's notes. */
const TYPE_CHECK = /^(?:apps\/pwa\/)?\.elanous-typecheck-scope-[\w-]+\.(?:tsbuildinfo|json)$/u;

/** The ignored paths that are not run state, each file by its name and kind. `files` = single files by their whole path (capsule-workspace-gc.yaml#ended_run_files). */
export function withoutRunState(tree: string, owner: string | undefined, ignored: readonly string[], files: readonly string[]): readonly string[] {
  if (!isLeftoverCopy(tree) && (!FLEET_COPY.test(tree) || !owner?.startsWith('mission:'))) return ignored;
  /** The first thing below this folder that no run of ours writes, or null. A link holds nothing of its own; an unreadable folder throws. */
  const strange = (rel: string, own: (file: string) => boolean): string | null => {
    for (const e of readdirSync(join(tree, rel), { withFileTypes: true })) {
      const at = `${rel}/${e.name}`;
      if (e.isSymbolicLink()) continue;
      const found = e.isDirectory() ? strange(at, own) : e.isFile() && own(at) ? null : `${at} (${e.isFile() ? 'file' : 'neither file nor folder'})`;
      if (found) return found;
    }
    return null;
  };
  return ignored.flatMap(path => {
    try {
      const rel = path.replace(/\/$/u, ''), s = lstatSync(join(tree, rel));
      if (s.isSymbolicLink()) return /(?:^|\/)node_modules$/u.test(rel) ? [] : [`${rel} (link)`];
      if (s.isFile()) return files.includes(rel) || TYPE_CHECK.test(rel) ? [] : [`${rel} (file)`];
      const found = rel === '.elanous-test' ? strange(rel, at => TEST_STATE.some(r => r.test(at.slice(rel.length + 1))))
        : rel === '.elanous' || rel === 'log' ? strange(rel, isOwnDebugLog) : path;
      return found ? [found] : [];
    } catch { return [`${path} (could not be read)`]; }
  });
}
