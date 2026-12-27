// GIT-LABEL-LEAVES-NESTED-CHECKOUTS — a seat with hundreds of checkouts below it costs the side server as much as one without.
//
// S: a pane's label watches its checkout. C: 12-26 the watch was one per folder of the whole tree; a seat keeps hundreds of checkouts under
// `.claude/wt`, so the server walked them all, and macOS' file-event service stood at a full core. A: one watch per top folder. The real folders,
// the real watches and real Git are used; what is counted is the watches and the Git runs.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createGitLabels, gitLabelRunner, labelWatches } from '../../../els/git-label.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const rest = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
const CHECKOUTS = 40; // not-policy: how many nested checkouts the fixture makes at a time
const nested = (root: string, from: number): void => {
  for (let i = from; i < from + CHECKOUTS; i++) for (const dir of ['src/deep', 'docs', 'test']) mkdirSync(join(root, '.claude', 'wt', `job-${i}`, dir), { recursive: true });
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GIT-LABEL-LEAVES-NESTED-CHECKOUTS', title: 'Checkouts kept below a seat add no watch, and its own files still change its label',
  async run(ctx) {
    const root = realpathSync(mkdtempSync(join(ctx.universeRoot, 'git-label-nested-')));
    const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    let labels: ReturnType<typeof createGitLabels> | undefined;
    try {
      git('init', '-b', 'main');
      mkdirSync(join(root, 'src', 'deep', 'er'), { recursive: true });
      writeFileSync(join(root, 'src', 'deep', 'er', 'own.txt'), 'clean');
      writeFileSync(join(root, '.gitignore'), '.claude/\n');
      git('add', '.'); git('-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', 'commit', '-m', 'seed');
      nested(root, 0);
      const folders = { gitDir: join(root, '.git'), commonGitDir: join(root, '.git') };
      const few = labelWatches(root, folders).length;
      nested(root, CHECKOUTS);
      const many = labelWatches(root, folders);
      if (many.length !== few) return simWorldFailure(`nested checkouts add watches: ${few} -> ${many.length}`, 'nested checkouts add watches');
      if (many.some(w => w.recursive && join(root, '.claude', 'wt').startsWith(w.dir))) return simWorldFailure('a watch reaches into the nested checkouts', 'a watch reaches into the nested checkouts');

      let calls = 0;
      labels = createGitLabels(async cwd => { calls++; return gitLabelRunner(cwd); }, undefined, undefined, undefined, 0);
      const until = async (done: () => boolean): Promise<boolean> => {
        for (let i = 0; i < 150 && !done(); i++) { labels?.refresh([root]); await rest(20); }
        return done();
      };
      if (!await until(() => labels?.labelFor(root)?.dirty === false)) return simWorldFailure('the first label did not arrive', 'the first label did not arrive');
      await rest(150); labels.refresh([root]); await rest(60);
      const before = calls;
      writeFileSync(join(root, '.claude', 'wt', 'job-0', 'src', 'deep', 'work.txt'), 'another checkout');
      await rest(200); labels.refresh([root]); await rest(60);
      if (calls !== before) return simWorldFailure(`a write in a nested checkout ran Git: ${before} -> ${calls}`, 'a write in a nested checkout ran Git');

      writeFileSync(join(root, 'src', 'deep', 'er', 'own.txt'), 'changed');
      if (!await until(() => labels?.labelFor(root)?.dirty === true)) return simWorldFailure('a change deep in the checkout did not reach the label', 'a change deep in the checkout did not reach the label');
      git('checkout', '--', '.');
      if (!await until(() => labels?.labelFor(root)?.dirty === false)) return simWorldFailure('the label did not come back clean', 'the label did not come back clean');

      // moved in whole, as a checkout or a build puts a folder down
      mkdirSync(join(root, '.git', 'later', 'below'), { recursive: true }); renameSync(join(root, '.git', 'later'), join(root, 'later'));
      await rest(200); labels.refresh([root]); await rest(100);
      await until(() => labels?.labelFor(root)?.dirty === false); await rest(200);
      const made = calls; // a file Git does not know yet leaves the label clean: the look itself is counted
      writeFileSync(join(root, 'later', 'below', 'new.txt'), 'new');
      if (!await until(() => calls > made)) return simWorldFailure('a file in a folder made later did not reach the label', 'a file in a folder made later did not reach the label');
      ctx.recorder.event('git-label.nested', { watches: many.length, checkouts: CHECKOUTS * 2, calls });
      return { ok: true };
    } finally {
      labels?.refresh([]);
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
