import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const RATCHET = 'test/classic-tui-retired-ratchet.test.ts';
const RETIRED_LEDGER = 'src/dashboard/commitment-ledger.ts';
const CANONICAL_LEDGER = 'src/commitment/ledger.ts';

// Synthetic inventory for the commit before the ledger moved. The real test
// supplies its own independent list when it checks the fixture's commits.
const SHARED_PATHS_BEFORE_MOVE = [
  'src/tui.ts',
  'src/dashboard/plugin-route-adapter.ts',
  RETIRED_LEDGER,
  'src/dashboard/seat-boot-preamble.ts',
  'src/seat/seat-local-instructions.ts',
  'src/commitment/turn-outcome-shadow.ts',
  'src/seat/seat-task-decompose.ts',
  'src/capture/tui-self-report.ts',
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLASSIC-RATCHET-CTR4-STALE',
  title: 'Verify R-CTR4 after the classic commitment ledger moves',
  async run({ universeRoot, recorder }) {
    const repo = join(universeRoot, 'classic-ratchet');
    mkdirSync(repo);
    const env = {
      ...process.env,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      LC_ALL: 'C',
      NO_COLOR: '1',
    };
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, env, stdio: 'pipe' });
    const runRatchet = () => {
      const result = spawnSync(process.execPath, ['test', RATCHET], {
        cwd: repo, env, encoding: 'utf8', timeout: 15_000,
      });
      if (result.error) throw result.error;
      return { status: result.status, output: result.stdout + result.stderr };
    };

    git('init', '-q', '-b', 'main');
    git('config', 'user.name', 'SimKit');
    git('config', 'user.email', 'simkit@example.invalid');
    for (const path of SHARED_PATHS_BEFORE_MOVE) {
      const file = join(repo, path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, 'export {};\n');
    }
    mkdirSync(join(repo, 'test'));
    copyFileSync(resolve(import.meta.dir, '../../../..', RATCHET), join(repo, RATCHET));
    git('add', '.');
    git('commit', '-qm', 'Before the classic ledger move');

    git('mv', RETIRED_LEDGER, CANONICAL_LEDGER);
    git('commit', '-qm', 'Move the ledger to its canonical location');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    recorder.event('classic-ratchet.ledger-moved', { from: RETIRED_LEDGER, to: CANONICAL_LEDGER });

    const main = runRatchet();
    recorder.event('classic-ratchet.main-tested', { status: main.status });
    if (main.status !== 0 || !/^\s+0 fail\b/m.test(main.output)) {
      return { ok: false, diff: `Expected zero ratchet failures on synthetic main: ${main.output.trim()}` };
    }

    git('switch', '-qc', 'remove-canonical-ledger');
    git('rm', '-q', CANONICAL_LEDGER);
    git('commit', '-qm', 'Remove the protected ledger');
    recorder.event('classic-ratchet.ledger-deleted', { path: CANONICAL_LEDGER });

    const deletion = runRatchet();
    const rejected = deletion.status === 1 && /^\s+1 fail\b/m.test(deletion.output) &&
      deletion.output.split('\n').some(line => line.startsWith('error: R-CTR4') && line.endsWith(CANONICAL_LEDGER));
    recorder.event('classic-ratchet.deletion-tested', { status: deletion.status, rejected });
    if (!rejected) {
      return { ok: false, diff: `Expected R-CTR4 to reject deletion of the canonical ledger: ${deletion.output.trim()}` };
    }
    return { ok: true };
  },
}];
