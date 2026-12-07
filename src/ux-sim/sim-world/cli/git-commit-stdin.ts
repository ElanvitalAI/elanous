import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { simCli, type InProcessCliOptions } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

const cell = 'ELN-GIT-COMMIT-STDIN';
const message = 'Synthetic commit body\n\nCo-Authored-By: A <a@example.com>\n';

interface CommitObservation {
  readonly input: 'piped-message' | 'unreadable-stdin' | 'message-write-failure';
  readonly before: string;
  readonly after: string;
  readonly exitCode: number | null;
  readonly stderr: string;
  readonly headMessage: string;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: cell,
  title: 'Refuse commit messages from stdin without changing HEAD',
  async run({ universeRoot, recorder }) {
    const cwd = join(universeRoot, 'repo');
    const home = join(universeRoot, 'home');
    mkdirSync(cwd);
    mkdirSync(home);
    const env: Record<string, string | undefined> = {};
    // simCli treats undefined overrides as deletions from the inherited environment.
    for (const key of Object.keys(process.env)) {
      if (key.startsWith('GIT_')) env[key] = undefined;
    }
    Object.assign(env, {
      HOME: home,
      XDG_CONFIG_HOME: home,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'SimKit',
      GIT_AUTHOR_EMAIL: 'simkit@example.test',
      GIT_COMMITTER_NAME: 'SimKit',
      GIT_COMMITTER_EMAIL: 'simkit@example.test',
      ELANOUS_AUTHOR_RUNTIME: 'eln',
      ELANOUS_SUPPRESS_XDG_WARNING: '1',
    });
    // git-spawn-allow: independent Git fixture and HEAD oracle for the CLI under test.

    const git = (...args: string[]) => execFileSync('git', args, {
      cwd, env: { ...process.env, ...env }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
    git('init', '-q', '--template=');
    git('commit', '-q', '--allow-empty', '-m', 'Baseline');
    writeFileSync(join(cwd, 'file.txt'), 'Staged change\n');
    git('add', 'file.txt');
    const baseline = git('rev-parse', 'HEAD');
    const options = { mode: 'spawn', cwd, env, stateRoot: join(universeRoot, 'state'),
      allowPaths: [['git', 'commit']], timeoutMs: 30_000 } as const;

    async function observe(
      input: CommitObservation['input'], args: string[],
      stdin: Pick<InProcessCliOptions, 'stdinText' | 'stdinFile'> = {},
    ): Promise<CommitObservation> {
      recorder.event('git.commit.input', { cell, input, args, synthetic: true, message });
      const before = git('rev-parse', 'HEAD');
      const result = await simCli(['git', 'commit', ...args], { ...options, ...stdin });
      const observation = {
        input, before, after: git('rev-parse', 'HEAD'), exitCode: result.exitCode,
        stderr: result.stderr, headMessage: git('log', '-1', '--format=%B'),
      };
      recorder.event('git.commit.result', { cell, ...observation });
      return observation;
    }

    const piped = await observe('piped-message', ['-F', '-'], { stdinText: message });

    // An open directory provides a valid fd but fails when read.
    const unreadableInput = join(universeRoot, 'unreadable-stdin');
    mkdirSync(unreadableInput);
    let readError: string | undefined;
    try {
      readFileSync(unreadableInput);
    } catch (error) {
      readError = (error as NodeJS.ErrnoException).code;
    }
    recorder.event('git.commit.stdin-fault', { cell, synthetic: true, readError });
    const unreadable = await observe('unreadable-stdin', ['-F', '-'], { stdinFile: unreadableInput });

    // Obstruct Git's commit-message write so the command reports a real write failure.
    const editMessage = join(cwd, '.git', 'COMMIT_EDITMSG');
    const messageFile = join(universeRoot, 'message.txt');
    writeFileSync(messageFile, message);
    renameSync(editMessage, join(universeRoot, 'baseline-message.txt'));
    mkdirSync(editMessage);
    const writeFailure = await observe('message-write-failure', ['-F', messageFile]);

    const refused = [piped, unreadable].every(result =>
      result.exitCode === 1 && result.stderr.includes('stdin commit messages are not supported'));
    const writeReported = writeFailure.exitCode !== null && writeFailure.exitCode !== 0 &&
      writeFailure.stderr.includes('COMMIT_EDITMSG');
    const headUnchanged = [piped, unreadable, writeFailure].every(result =>
      result.before === baseline && result.after === baseline && result.headMessage === 'Baseline');
    const pass = refused && readError === 'EISDIR' && writeReported && headUnchanged;
    recorder.event('done-when', { cell, synthetic: true, pass, refused, readError, writeReported, headUnchanged });
    return pass ? { ok: true } : {
      ok: false, diff: JSON.stringify({ readError, piped, unreadable, writeFailure }),
    };
  },
}];
