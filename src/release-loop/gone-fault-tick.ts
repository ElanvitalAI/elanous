import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveLandRepo } from '../land-graph/land-repo.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { liveDeskStore, loadJobKinds } from '../kit/gate-desk/live.js';
import { policiesDir } from '../kit/ops-values/reader.js';
import { rawBoardVersion } from '../ops-dashboard/current-version.js';
import { tryAdvisoryFileLock } from '../storage/advisory-file-lock.js';
import { closeGoneTypes } from './gone-types.js';
import { closeTargetCells } from './target-cells.js';
import { loadGonePolicy, tickGoneDesk, type GoneRound } from './gone-fault-desk.js';
import { tellTestsLost } from './tests-lost.js';
import { projectRecipeFriction } from './recipe-friction-board.js';

export function liveGoneFaultTick(): { outcome: 'ok' | 'fail'; why?: string } & Partial<GoneRound> {
  const stateRoot = effectiveInstanceRoot();
  const release = tryAdvisoryFileLock(join(stateRoot, 'gate-desk', 'locks', 'gone-faults.lock'));
  if (!release) return { outcome: 'ok', why: 'A round is already running' };
  try {
    // Both shipped writers use these instance-local roots. A failed write leaves the ledger intact for the next pass.
    for (const root of [stateRoot, join(stateRoot, 'desktop', 'screen-ledger')]) {
      try {
        const result = projectRecipeFriction(root, rawBoardVersion());
        if (result.failed) console.error('recipe-friction: rows not written; retry next pass', result.failed);
      } catch (error) { console.error('recipe-friction: ledger unavailable; retry next pass', error); }
    }
    const repo = liveLandRepo().root;
    if (!repo) throw new Error('Main repository is unavailable');
    const main = spawnSync('git', ['rev-parse', '--verify', 'refs/remotes/origin/main^{commit}'], { cwd: repo, encoding: 'utf8', timeout: 10_000 });
    if (main.status !== 0 || !/^[0-9a-f]{40}$/u.test(main.stdout.trim())) throw new Error('Main commit is unavailable');
    const policy = loadGonePolicy(join(policiesDir(), 'gone-faults.yaml'), stateRoot), began = performance.now();
    const desk = tickGoneDesk({ version: rawBoardVersion(), repo, main: main.stdout.trim(), now: new Date(), stateRoot,
      policy, store: liveDeskStore(stateRoot), kinds: loadJobKinds() });
    const types = closeGoneTypes(rawBoardVersion(), { repo, stateRoot, now: () => new Date(), dryRun: false, hasTime: () => performance.now() - began < policy.writeSeconds * 1500 }) /* half as long again: the type errors have their turn after the tests */;
    // The cells made for the scene of another cell: they end when that scene does its work (SCENE-CELL-ENDS-WITH-ITS-TARGET).
    const targets = closeTargetCells(rawBoardVersion(), { repo, main: main.stdout.trim(), stateRoot, now: () => new Date(), dryRun: false, hasTime: () => performance.now() - began < policy.writeSeconds * 1500 });
    const told = (answers: readonly { readonly closed: boolean; readonly why: string }[]): { completed: number; open: Record<string, number> } => {
      const open: Record<string, number> = {};
      for (const one of answers) if (!one.closed) { const why = one.why.replace(/\b[0-9a-f]{12}\b/gu, '…').slice(0, 90); open[why] = (open[why] ?? 0) + 1; } // not-policy: one line a round
      return { completed: answers.filter(one => one.closed).length, open };
    };
    const result: GoneRound = { ...desk, types: told(types), targets: told(targets) };
    mkdirSync(join(stateRoot, 'gate-desk'), { recursive: true });
    // One line a round: a loop that asks for nothing is seen here, and not only by its being on time.
    appendFileSync(join(stateRoot, 'gate-desk', 'gone-faults-rounds.jsonl'), JSON.stringify({ at: new Date().toISOString(), ...result }) + '\n');
    try { tellTestsLost(stateRoot, new Date()); } catch (error) { console.error('tests-lost: no letter; the next round writes it', error); }
    writeFileSync(join(stateRoot, 'gate-desk', 'gone-faults-tick.done'), new Date().toISOString());
    return { outcome: 'ok', ...result };
  } catch (error) { return { outcome: 'fail', why: error instanceof Error ? error.message : String(error) }; }
  finally { release(); }
}

if (import.meta.main) console.log(JSON.stringify(liveGoneFaultTick()));
