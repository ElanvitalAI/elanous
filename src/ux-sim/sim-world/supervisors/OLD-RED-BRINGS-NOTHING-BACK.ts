// OLD-RED-BRINGS-NOTHING-BACK. S: a repair of a test on main ended with that test green. Q: which later report of a red opens it again?
// A: only one that was measured on a commit of main after that green, and seen on two servers. The scene writes the reports through the product's
// own door, and lets the product's own tick read them in a real small repository.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitAt, type GitRun } from '../../../git-fs/smart-run.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { knownTestTick } from '../../../land-graph/train/known-test-repair.js';
import { reportTests } from '../../../land-graph/train/known-tests.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const FILE = 'src/sample.test.ts', TEST = `${FILE} > returns the sum`;
const START = Date.parse('2026-12-29T09:00:00Z'), GREEN = Date.parse('2026-12-29T09:10:00Z');
type Where = 'before' | 'green' | 'after' | 'later' | 'unnamed';

/** `true` = the failure was written down again after its repair had ended green. */
async function reopened(root: string, reds: readonly (readonly [Where, string])[], silent = false): Promise<boolean> {
  const repo = join(root, 'repo'), git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', ...args], { cwd: repo, encoding: 'utf8' }).trim();
  mkdirSync(join(repo, 'src'), { recursive: true });
  git('init', '-q');
  const commit = (text: string): string => { writeFileSync(join(repo, FILE), text); git('add', '.'); git('commit', '-qm', text); return git('rev-parse', 'HEAD'); };
  const main = { before: commit('one'), green: commit('two'), after: commit('three'), later: commit('four'), unnamed: undefined };
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  const real = gitAt(repo), read: GitRun = silent ? (() => ({ status: 128, stdout: '', stderr: 'no answer' })) as never : real;
  const state = join(root, 'state'), dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', state);
  mkdirSync(dir, { recursive: true });
  const tick = async (minute: number, at?: Where, host?: string): Promise<void> => {
    const now = new Date(START + minute * 60_000); // not-policy: minutes of a made-up clock
    if (at) reportTests(state, 'pregate:one', now, [TEST], undefined, undefined, host, main[at]);
    await knownTestTick(state, now, undefined, read);
  };
  await tick(0, 'before');
  const file = join(dir, 'ledger.json'), ledger = JSON.parse(readFileSync(file, 'utf8'));
  Object.assign(Object.values(ledger.goals)[0] as object, { status: 'done', greenReceipt: `test green ${main.green} 3 pass 0 fail`, greenAt: new Date(GREEN).toISOString() });
  writeFileSync(file, JSON.stringify(ledger));
  await tick(11); // not-policy: a minute after that green
  let minute = 20; // not-policy: later on the made-up clock
  for (const [at, host] of reds) await tick(minute++, at, host);
  return failures(state).some(r => Math.max(r.submitted, r.lastSeen ?? 0) > GREEN);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OLD-RED-BRINGS-NOTHING-BACK', title: 'A repair that ended green comes back only for a new failure on a later main, seen on two servers',
  async run(ctx) {
    const at = (name: string) => join(ctx.universeRoot, name);
    const seen = {
      olderMainOnTwoServers: await reopened(at('older'), [['before', 'server-a'], ['before', 'server-b']]),
      sameMainOnTwoServers: await reopened(at('same'), [['green', 'server-a'], ['green', 'server-b']]),
      laterMainOnOneServerTwice: await reopened(at('one'), [['after', 'server-a'], ['later', 'server-a']]),
      laterMainAndOlderMain: await reopened(at('mixed'), [['after', 'server-a'], ['before', 'server-b']]),
      noCommitNamed: await reopened(at('unnamed'), [['unnamed', 'server-a'], ['unnamed', 'server-b']]),
      laterMainOnTwoServers: await reopened(at('two'), [['after', 'server-a'], ['later', 'server-b']]),
      gitDoesNotAnswer: await reopened(at('silent'), [['before', 'server-a'], ['before', 'server-b']], true),
    };
    ctx.recorder.event('old-red-proof', seen);
    const back = Object.entries(seen).filter(([, v]) => v).map(([k]) => k).join();
    return back === 'laterMainOnTwoServers,gitDoesNotAnswer' ? { ok: true as const } : simWorldFailure('the wrong reports brought the repair back', JSON.stringify(seen));
  },
}];
