// PUSH-NAMES-ITS-BRANCH — nobody can judge whose branch a push updates when Git does not say where it goes. 12-28: such a push went
// through onto another seat's branch. Here the shipped command pushes with the real git to a real local remote; only two things are
// staged: the remote's address reads like GitHub, and git's answer to the question before the push can be missing.
import { execFile, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { elanousInvocation } from '../../../instance/spawn-elanous.js';
import { createTempGitRepo } from '../../temp-git-repo.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext } from '../types.js';

const ADDRESS = 'https://github.com/example/project.git';
const UNKNOWN = 'it is not known which branch this push goes to';
const NAME_IT = 'Name the branch and push again: eln git push origin HEAD:refs/heads/<branch>';
const THEIRS = 'tc/their-work';

interface Step {
  readonly name: string; readonly answer: 'silent' | 'says'; readonly args: readonly string[]; readonly ref: string; readonly stands: string;
  readonly goes?: true; readonly says: readonly string[]; /** GitHub gives no answer */ readonly noHub?: true; /** from a checkout without a current branch */ readonly detached?: true;
}

async function pushes(ctx: SimWorldScenarioContext, stepsOf: (mine: string, theirs: string) => readonly Step[], unknown: number) {
  const fixture = createTempGitRepo({ branch: 'work', commits: [{ message: 'Work\n\nSeat: OP\nRuntime: eln\nModel: none\n' }] });
  try {
    const git = (...args: string[]) => fixture.git(fixture.repo, args).trim();
    const mine = git('rev-parse', 'HEAD'), theirs = git('rev-parse', 'HEAD~1');
    git('push', '-q', 'origin', `${theirs}:refs/heads/${THEIRS}`);
    git('config', 'push.default', 'upstream');
    git('push', '-q', 'origin', `${theirs}:refs/heads/op/old`);
    git('branch', 'op/short'); git('tag', 'v1'); git('tag', 'tc/v1');
    git('remote', 'add', 'second', fixture.remote);
    const detached = join(ctx.universeRoot, 'detached'); git('worktree', 'add', '-q', '--detach', detached);
    git('config', 'branch.work.remote', 'origin'); git('config', 'branch.work.merge', `refs/heads/${THEIRS}`);

    const bin = join(ctx.universeRoot, 'bin'); mkdirSync(bin, { recursive: true });
    const real = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
    writeFileSync(join(bin, 'git'), `#!/bin/sh
n=$#
while [ $n -gt 0 ]; do a=$1; shift; [ "$a" = '${ADDRESS}' ] && a='${fixture.remote}'; set -- "$@" "$a"; n=$((n-1)); done
case " $* " in
  *" remote get-url "*) echo '${ADDRESS}'; exit 0 ;;
  *" push "*"--dry-run --porcelain "*)
  if [ "$SCENE_GIT" = silent ]; then echo 'fatal: the remote end hung up unexpectedly' >&2; exit 128; fi
  '${real}' "$@" | sed 's|^To .*|To ${ADDRESS}|'; exit 0 ;;
esac
exec '${real}' "$@"
`);
    writeFileSync(join(bin, 'gh'), `#!/bin/sh
if [ "$SCENE_HUB" = silent ]; then echo 'error connecting to api.github.com' >&2; exit 1; fi
case " $* " in *"/pulls "*) echo '[]' ;; *) echo '{"full_name":"example/project"}' ;; esac
`);
    for (const name of ['git', 'gh']) chmodSync(join(bin, name), 0o755);

    const at = (ref: string) => git('ls-remote', fixture.remote, ref).split(/\s/u)[0] ?? '';
    const from = (step: Step) => step.detached ? detached : fixture.repo;
    const push = (step: Step) => new Promise<{ went: boolean; said: string }>((done) => {
      const command = elanousInvocation([`--test=${join(ctx.universeRoot, 'command')}`, 'git', 'push', ...step.args], { cwd: from(step), stateDir: join(ctx.universeRoot, 'command'),
        env: { ...process.env, ...fixture.gitEnv, NODE_ENV: 'test', PATH: `${bin}:${process.env.PATH ?? ''}`, SCENE_GIT: step.answer, SCENE_HUB: step.noHub ? 'silent' : 'says', ELANOUS_TRACK: 'OP',
          HOME: ctx.universeRoot, XDG_CONFIG_HOME: join(ctx.universeRoot, '.config'), XDG_STATE_HOME: join(ctx.universeRoot, '.local', 'state'),
          ELANOUS_SUPPRESS_XDG_WARNING: '1' } });
      execFile(command.command, command.args, { cwd: from(step), encoding: 'utf8', timeout: 120_000, env: command.env,
      }, (error, _out, said) => done({ went: !error, said: `${said}${error?.killed ? ' (no end in time)' : ''}` }));
    });
    const steps = stepsOf(mine, theirs);
    const answers = await Promise.all(steps.map((step) => push(step)));
    for (const [i, step] of steps.entries()) {
      const { went, said } = answers[i]!, now = at(step.ref);
      const ok = went === (step.goes === true) && now === step.stands && step.says.every((words) => said.includes(words));
      ctx.recorder.event('push.names-its-branch', { step: step.name, went, moved: now === mine });
      if (!ok) return simWorldFailure(`${step.name}: went=${went}, ${step.ref} at ${now === mine ? 'our commit' : now || 'nothing'}`, said.slice(-900));
    }
    const rows = readdirSync(ctx.universeRoot, { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('push-owner-guard.jsonl'))
      .flatMap((file) => readFileSync(join(ctx.universeRoot, file), 'utf8').trim().split('\n')).filter((row) => row.includes('unknown-destination-refused'));
    if (rows.length !== unknown) return simWorldFailure('every refusal of an unknown branch stands in the record of the guard', `${rows.length} rows, not ${unknown}`);
    return { ok: true } as const;
  } finally { fixture.cleanup(); }
}

const TC = `${THEIRS} owned by seat TC is another seat's branch`;
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PUSH-NAMES-ITS-BRANCH',
  title: 'A push whose branch is not known is refused and says how to name it',
  run: (ctx) => pushes(ctx, (mine, theirs) => [
        { name: 'no branch named, Git silent', answer: 'silent', args: [], ref: `refs/heads/${THEIRS}`, stands: theirs, says: [UNKNOWN, 'hung up unexpectedly', NAME_IT] },
        { name: 'the owner override does not help while the branch is unknown', answer: 'silent', args: ['--force-owner'], ref: `refs/heads/${THEIRS}`, stands: theirs, says: [UNKNOWN] },
        { name: 'their branch named, Git silent', answer: 'silent', args: ['origin', `HEAD:refs/heads/${THEIRS}`], ref: `refs/heads/${THEIRS}`, stands: theirs, says: ["another seat's branch"] },
        { name: 'own branch named, Git silent', answer: 'silent', args: ['origin', 'HEAD:refs/heads/op/mine'], ref: 'refs/heads/op/mine', stands: mine, goes: true, says: [] },
        { name: 'own branch by its short name, Git silent', answer: 'silent', args: ['origin', 'op/short'], ref: 'refs/heads/op/short', stands: mine, goes: true, says: [] },
        { name: 'no branch named, Git says it is theirs', answer: 'says', args: [], ref: `refs/heads/${THEIRS}`, stands: theirs, says: ["another seat's branch"] },
        { name: 'own branch, Git says so', answer: 'says', args: ['origin', 'HEAD:refs/heads/op/second'], ref: 'refs/heads/op/second', stands: mine, goes: true, says: [] },
        { name: 'a tag is no branch and goes', answer: 'says', args: ['origin', 'refs/tags/v1'], ref: 'refs/tags/v1', stands: mine, goes: true, says: [] },
  ], 2),
}, {
  id: 'PUSH-JUDGED-WITHOUT-ALL-ANSWERS',
  title: 'Without a current branch, to another remote or without GitHub only another seat\'s branch is refused, and so are its deletion and tags',
  run: (ctx) => pushes(ctx, (mine, theirs) => {
    const at = { answer: 'says', ref: `refs/heads/${THEIRS}`, stands: theirs, says: [TC] } as const;
    const goes = (name: string, args: readonly string[], ref: string, more: Partial<Step> = {}): Step => ({ name, answer: 'says', args, ref, stands: mine, goes: true, says: [], ...more });
    const to = `HEAD:refs/heads/${THEIRS}`;
    return [
      { ...at, name: 'no current branch, onto theirs', args: ['origin', to], detached: true },
      goes('no current branch, onto our own', ['origin', 'HEAD:refs/heads/op/detached'], 'refs/heads/op/detached', { detached: true }),
      { ...at, name: 'another remote, onto theirs', args: ['second', to] },
      { ...at, name: 'the remote by its address, onto theirs', args: [ADDRESS, to] },
      goes('another remote, a branch of no seat', ['second', 'HEAD:refs/heads/fix/second'], 'refs/heads/fix/second'),
      { ...at, name: 'GitHub silent, onto theirs', args: ['origin', to], noHub: true },
      goes('GitHub silent, onto our own', ['origin', 'HEAD:refs/heads/op/no-hub'], 'refs/heads/op/no-hub', { noHub: true }),
      goes('GitHub silent, a branch of no seat', ['origin', 'HEAD:refs/heads/capsule/no-hub'], 'refs/heads/capsule/no-hub', { noHub: true }),
      { ...at, name: 'their branch taken away', args: ['origin', '--delete', THEIRS] },
      { ...at, name: 'their branch taken away, Git silent', answer: 'silent', args: ['origin', `:refs/heads/${THEIRS}`] },
      goes('our own branch taken away', ['origin', '--delete', 'op/old'], 'refs/heads/op/old', { stands: '' }),
      { ...at, name: 'a tag under their name', args: ['origin', 'refs/tags/tc/v1'], ref: 'refs/tags/tc/v1', stands: '', says: ["tc/v1 owned by seat TC is another seat's tag"] },
    ];
  }, 0),
}];
