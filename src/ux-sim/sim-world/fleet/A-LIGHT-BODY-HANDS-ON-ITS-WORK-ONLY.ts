// S: a light body on a server hands its work over by a branch; the parent commits what the body left. C: on 2027-01-01 that step took everything in the folder: 218 files
// of a scene's run folder in one pull request, texts at the top of the repository in 72 that were sent back for it within six hours, and a key file would have gone the
// same way. Q: what does the branch hold? A: the work, and nothing else; what stays behind is named, by name only. Real: git, the commit step of the hand-over and of the
// salvage. Made up: the repository, the files and the key file (its text is the marker below and appears in no commit, no message and no answer).
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { commitSalvageWork } from '../../../worker/capsule-salvage-push.js';
import { shipLocal } from '../../../worker/capsule-ship-to-hq.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ID = 'A-LIGHT-BODY-HANDS-ON-ITS-WORK-ONLY', MARK = 'made-up-text-of-a-key-file', KEYS = ['.env.local', 'apps/phone/AuthKey_MADEUP.p8', 'scratch/auth.json'];
const LEFT = [...KEYS, '.tmp-played-1/run.json', 'A-GOAL.pr.md'], WORK = ['apps.config.json', 'src/a.ts', 'src/new/b.ts'];
const GOAL = 'A-GOAL: the page grows. Add the settings file apps.config.json at the top of the repository.';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: ID, title: 'A light body hands on its work only: key files, run folders and notes at the top stay in its folder and are named',
  async run(ctx) {
    const folder = (name: string) => {
      const repo = join(ctx.universeRoot, name); mkdirSync(repo, { recursive: true });
      const git = (args: readonly string[]): string => execFileSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      const put = (files: readonly string[], text: string) => { for (const f of files) { mkdirSync(dirname(join(repo, f)), { recursive: true }); writeFileSync(join(repo, f), text); } };
      git(['init', '-q', '-b', 'main']); put(['src/a.ts', 'README.md', 'apps/phone/app.ts'], 'base\n'); git(['add', '-A']); git(['commit', '-qm', 'base']);
      const base = git(['rev-parse', 'HEAD']).trim(); git(['update-ref', 'refs/remotes/origin/main', base]);
      return { repo, git, put, base };
    };
    const end = { state: 'done' as const, turns: 1, sessionId: null, reason: 'done', reply: '' };
    const policy = { env: 'E', value: '1', from: 'a', runtime: 'b', branchPrefix: 'capsule/' };
    const ship = (f: ReturnType<typeof folder>) => shipLocal({ id: 'one', goalId: 'A-GOAL', goal: GOAL, baseSha: f.base, end, policy, git: f.git });

    for (const way of ['hand-over', 'salvage'] as const) {
      const f = folder(way); f.put(WORK, 'work\n'); f.put(LEFT, MARK);
      f.git(['add', '-f', KEYS[0]!]); // the body had staged one of them itself
      const said = way === 'hand-over' ? ship(f).line : commitSalvageWork('one', GOAL, end, f.git).join('\n');
      const held = f.git(['show', '--name-only', '--format=', 'HEAD']).trim().split('\n').sort(), all = f.git(['log', '-p', '--format=%B', `${f.base}..HEAD`]);
      ctx.recorder.event('committed', { way, held });
      if (JSON.stringify(held) !== JSON.stringify(WORK)) return simWorldFailure(`${way}: the commit holds the work and nothing else`, JSON.stringify(held));
      const named = way === 'hand-over' ? all : said;
      for (const name of LEFT) {
        if (!named.includes(name.split('/')[0]!)) return simWorldFailure(`${way}: what was left out is named`, named.slice(0, 600));
        if (!existsSync(join(f.repo, name))) return simWorldFailure(`${way}: nothing is removed from the folder`, name);
      }
      if (`${all}${said}`.includes(MARK)) return simWorldFailure(`${way}: the text of a key file is nowhere`, way);
    }

    // Nothing but leftovers: no commit, and the hand-over says so.
    const idle = folder('idle'); idle.put(LEFT.slice(0, -1), MARK);
    const none = ship(idle);
    if (none.branch || !none.noChange || idle.git(['rev-parse', 'HEAD']).trim() !== idle.base) return simWorldFailure('leftovers alone are no work', none.line);

    // A new file at the top is all there is: it may be the work, so it is handed on and not lost without a word; the key files beside it are not.
    const top = folder('top'); top.put([...KEYS, 'A-GOAL.pr.md'], 'text\n');
    const handed = ship(top), had = handed.branch ? top.git(['show', '--name-only', '--format=', handed.branch]).trim() : '';
    if (had !== 'A-GOAL.pr.md') return simWorldFailure('the only work, a file at the top, is handed on alone', `${handed.line} ${had}`);

    // The body committed the key file itself, and took it away again in a second commit: the first one would still travel.
    const own = folder('own'); own.put(['src/a.ts'], 'work\n'); own.put([KEYS[1]!], MARK); own.git(['add', '-A']); own.git(['commit', '-qm', 'by the body']);
    own.git(['rm', '-q', KEYS[1]!]); own.git(['commit', '-qm', 'taken away']);
    const stopped = ship(own);
    ctx.recorder.event('own-commit', { line: stopped.line });
    if (stopped.branch || !stopped.line.includes('named like a key') || !stopped.line.includes('AuthKey_MADEUP.p8') || stopped.line.includes(MARK)) return simWorldFailure('a commit that holds a key file is not handed on', stopped.line);
    return { ok: true };
  },
}];
