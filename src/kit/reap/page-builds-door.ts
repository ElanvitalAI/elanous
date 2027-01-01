// OLD-SCREENS-ON-NAMED-MACS: the cleaner of old web builds (page-builds.ts, its own rules) for a machine of our own. On rented servers it stays part of
// the test-folder pass. S: 01-01 msb1 kept 189 old screens, minih 395, HQ 254. C: that cleaner ran on rented servers only. A: on a Mac it lists, and it
// removes only when HQ says that `old_screens_host` (host-room.yaml) names this machine. `clean` has no part in it.
// Three faces: seen = <state>/loops/page-builds.json and HQ's room.json `screens` · why = macrophage-hygiene.yaml `page_builds` · repair = the next pass.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { spawnElanous } from '../../instance/spawn-elanous.js';
import { dropHandWtAgeLock, handWtAgeRunning, loadHandWtAgePolicy, takeHandWtAgeLock } from './hand-wt-age.js';
import { openDeletionList } from './listed-first.js';
import { loadPageBuildPolicy, removeOldPageBuilds, type PageBuildDeps, type PageBuildPolicy, type PageBuildReceipt } from './page-builds.js';
import { liveTestFolderDeps } from './test-folders.js';

export const OLD_SCREENS_VALUE = 'host-room.yaml#old_screens_host';
/** What HQ says to a named machine. */
export const oldScreensYes = (host: string): string => `${OLD_SCREENS_VALUE}=${host}`;
const isYes = (text: string | undefined): boolean => text !== undefined && text.startsWith(`${OLD_SCREENS_VALUE}=`) && /^[\w.-]+$/u.test(text.slice(OLD_SCREENS_VALUE.length + 1));

export interface PageBuildsPass extends PageBuildReceipt { schema: 'page-builds-receipt/1'; at: string; /** HQ named this machine */ named: boolean; /** listed now, removed by a later pass */ waiting: number }

/** `eln hand workspace gc --page-builds`: the list · `--apply --allowed-by <value>` = remove what an earlier pass listed · `--last --detach` = the last receipt, and start the next pass. */
export async function pageBuildsCommand(o: { apply?: boolean; last?: boolean; detach?: boolean; allowedBy?: string },
  at: { stateRoot?: string; policy?: PageBuildPolicy; deps?: PageBuildDeps; start?: (args: string[]) => boolean } = {}): Promise<void> {
  const root = at.stateRoot ?? effectiveInstanceRoot(), deps = at.deps ?? liveTestFolderDeps, locks = loadHandWtAgePolicy(), named = isYes(o.allowedBy);
  const file = join(root, 'loops', 'page-builds.json'), say = (v: unknown) => { process.stdout.write(`${JSON.stringify(v)}\n`); };
  if (o.last) {
    const running = handWtAgeRunning(file, locks);
    const start = at.start ?? ((args: string[]) => { const c = spawnElanous(args, { detached: true, stdio: 'ignore' }); c.on('error', () => { /* the next answer shows no new receipt */ }); c.unref(); return c.pid !== undefined; });
    const started = !!o.detach && named && !running && start(['hand', 'workspace', 'gc', '--page-builds', '--apply', '--allowed-by', o.allowedBy!, '--json']);
    let last: PageBuildsPass | null = null;
    try { last = JSON.parse(readFileSync(file, 'utf8')) as PageBuildsPass; } catch { /* no pass yet */ }
    say({ schema: 'page-builds-answer/1', running, started, last: last && { ...last, removed: last.removed.length } });
    return;
  }
  const apply = !!o.apply && named;
  if (apply && !takeHandWtAgeLock(file, locks)) { say({ outcome: 'running' }); return; }
  try {
    const now = new Date(deps.now()), list = openDeletionList(join(root, 'loops', 'page-builds-listed.json'), now, locks.listedForMin);
    const r: PageBuildsPass = { schema: 'page-builds-receipt/1', at: now.toISOString(), named, ...removeOldPageBuilds({ apply, policy: at.policy ?? loadPageBuildPolicy(), list }, deps), waiting: list.waiting.length };
    // The list alone writes nothing: no hour starts because somebody looked.
    if (apply) { list.save(); mkdirSync(dirname(file), { recursive: true }); writeFileSync(`${file}.tmp`, JSON.stringify(r)); renameSync(`${file}.tmp`, file); }
    say(r);
    if (r.refused) process.exitCode = 1;
  } finally { if (apply) dropHandWtAgeLock(file); }
}
