import { runPullWaitingCase } from '../../federation-day-world.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-50567-1',
  title: 'Waiting cells are handed to idle hands over two simulated hours',
  async run() {
    const before = runPullWaitingCase('before', 1);
    const after = runPullWaitingCase('after', 1);
    const failures: string[] = [];
    if (after.claims <= 0) failures.push('no cells claimed');
    if (after.coordinatorCellClaims <= 0) failures.push('no coordinator-held cells claimed');
    if (after.stewardWakes !== 0 || after.takeWorkNextNudges !== 0) failures.push('expected direct assignments rather than wake-and-pull fallback');
    if (after.idleWithWorkHandMin >= before.idleWithWorkHandMin / 2) failures.push('idle-with-work did not fall by half');
    if (after.cellsGreen <= before.cellsGreen) failures.push('no additional green cells');
    if (before.doubleClaims !== 0 || after.doubleClaims !== 0) failures.push('double claim');
    return failures.length ? simWorldFailure(failures.join('; '), `before=${JSON.stringify(before)}\nafter=${JSON.stringify(after)}`) : { ok: true };
  },
}];
