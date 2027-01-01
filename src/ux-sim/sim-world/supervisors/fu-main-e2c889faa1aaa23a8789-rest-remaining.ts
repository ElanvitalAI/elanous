import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileDeskStore, parseJobKinds } from '../../../kit/gate-desk/index.js';
import { createPrFactsPort } from '../../../kit/pr-facts/port.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'FU-MAIN-E2C889FAA1AAA23A8789-REST-REMAINING';
const sha = (n: number): string => n.toString(16).padStart(40, '0');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Main moves keep one facts job while overlap is checked on every move',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'pr-facts-main-moves');
    const store = fileDeskStore(join(root, 'desk'));
    const kinds = parseJobKinds(readFileSync(join(import.meta.dir, '../../../../graphs/policies/job-kinds.yaml'), 'utf8'));
    const overlapped = new Set([31, 32, 33]);
    const head = (pr: number): string => sha(0x10000 + pr);
    let main = sha(1);
    let build = sha(0x900);
    let overlapChecks = 0;
    const port = createPrFactsPort({
      home: join(root, 'home'),
      inputs: () => ({ policyHash: 'f'.repeat(64), build, main }),
      desk: () => ({ store, kinds }),
      by: 'JUDGE-BUTLER',
      prefetchMax: 999,
      log: () => {},
      overlap: (pr, _head, _from, _to) => {
        overlapChecks++;
        return overlapped.has(pr);
      },
    });
    const sweep = (): void => {
      for (let pr = 1; pr <= 33; pr++) port(pr, head(pr), null, false);
    };

    sweep();
    for (let move = 2; move <= 11; move++) {
      main = sha(move);
      build = sha(0x900 + move);
      sweep();
    }

    const jobs = (pr: number) => store.list().filter(job => job.kind === 'pr-facts' && job.params.pr === String(pr));
    const badJobs = Array.from({ length: 33 }, (_, index) => index + 1)
      .filter(pr => jobs(pr).length !== 1 || jobs(pr)[0]?.status !== 'queued' || jobs(pr)[0]?.params.main !== sha(1));
    const cancelled = store.list().filter(job => job.status === 'cancelled').length;
    const expectedChecks = 33 * 10;
    const observed = { overlapChecks, expectedChecks, cancelled, badJobs };
    ctx.recorder.event('pr-facts.main-moves', observed);
    if (badJobs.length || cancelled !== 0 || overlapChecks !== expectedChecks) {
      return simWorldFailure(`Expected one queued sha(1) job per PR, zero cancellations, and ${expectedChecks} overlap checks; observed ${JSON.stringify(observed)}`);
    }
    return { ok: true };
  },
}];
