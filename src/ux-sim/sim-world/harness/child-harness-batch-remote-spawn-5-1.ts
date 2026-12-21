import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { liveBatchRemote } from '../../../worker/fleet-batch-remote.js';
import { sceneChildTestCommand } from '../../simkit/scene-child-test.js';
import { runGateHostPregate, type GateHostStepRun } from './gate-host-pregate.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const owner = 'src/harness/self-send-remote.ts';
const regression = 'src/harness/self-send-remote.test.ts';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHILD-HARNESS-BATCH-REMOTE-SPAWN-5-1',
  title: 'Refreshed remote-spawn expectations pass gate-host pregate',
  async run(ctx) {
    const root = ctx.universeRoot;
    function step(name: string, argv: string[], cwd = repo, input?: string) {
      const env = { ...process.env };
      delete env.ELANOUS_CONFIG_DIR;
      const p = spawnSync(argv[0]!, argv.slice(1), { cwd, input, env, encoding: 'utf8', timeout: 300_000 });
      const output = [p.stdout, p.stderr, p.error?.message].filter(Boolean).join('\n').trim();
      const result = { exit: p.status ?? 128, tail: output.slice(-2000) };
      ctx.recorder.event(name, { argv, ...result });
      return { ...result, output };
    }

    const readMain = (cwd: string) => step('origin.read', ['git', 'show', 'origin/main:' + owner], cwd);
    const empty = join(root, 'empty');
    if (step('origin.fixture', ['git', 'init', '-q', empty]).exit !== 0) return simWorldFailure('Cannot create empty repository');
    const missing = readMain(empty);
    if (!missing.exit || !missing.tail.includes('origin/main')) return simWorldFailure(JSON.stringify(missing), 'Missing origin/main went undetected');
    const main = step('origin.verify', ['git', 'rev-parse', '--verify', 'origin/main^{commit}']);
    if (main.exit || !/^[a-f0-9]{40}$/.test(main.tail)) return simWorldFailure(main.tail);
    const source = readMain(repo);
    if (source.exit) return simWorldFailure(source.tail);
    const found = step('owner.search', ['rg', '-n', '^export function sendRemotePodRun\\(', '-'], repo, source.output);
    if (found.exit || !found.tail.includes('export function sendRemotePodRun(')) return simWorldFailure(found.tail);
    const table = JSON.parse(readFileSync(join(repo, 'src/ux-sim/worlds/expect/harness/remote-child-test-universe-1.json'), 'utf8'));
    const expected = table.entries['harness/GATE-HOST-PREGATE']?.expect;
    ctx.recorder.event('pregate.expect', { owner, expected });
    if (expected !== 'green') return simWorldFailure('Expected green, got ' + expected);

    // Even a complete-looking receipt cannot override a dropped SSH connection.
    for (const code of [0, 255]) {
      let host = '';
      const remote = liveBatchRemote('https://example.invalid/repo.git', 10_000, {
        artifactRoot: root,
        exec(argv) {
          host = argv.at(-2)!;
          const receipt = JSON.stringify({ envelopes: [{ id: 'cell', state: 'done', left: [], summary: 'CHILD_RESULT cell pr=41 head=abcdef012345' }] });
          return spawn('/bin/sh', ['-c', 'read -r goal && printf "%s" "$1"; exit "$2"', 'ssh', receipt, String(code)], { cwd: root });
        },
      });
      const reply = await remote.run('gate-worker', { id: 'cell', goal: 'Build feature' });
      ctx.recorder.event('remote.batch', { host, code, reply });
      if (host !== 'gate-worker' || (code === 255 ? reply.state !== 'lost'
        : reply.state !== 'finished' || reply.envelope.state !== 'done' || reply.envelope.summary !== 'CHILD_RESULT cell pr=41 head=abcdef012345')) {
        return simWorldFailure(JSON.stringify({ host, code, reply }), 'Remote batch host, head or outcome mismatch');
      }
    }

    // Mutate only the expected execution host in a private copy. Imports still resolve to production.
    const dir = join(root, 'harness');
    mkdirSync(dir, { recursive: true });
    symlinkSync(join(repo, 'src/self-implement'), join(root, 'self-implement'));
    for (const file of ['self-send-remote.ts', 'self-send-routing-guard.ts']) symlinkSync(join(repo, 'src/harness', file), join(dir, file));
    const mutant = join(dir, 'self-send-remote.test.ts');
    writeFileSync(mutant, readFileSync(join(repo, regression), 'utf8').replace("executionHost: 'msb1'", "executionHost: 'wrong-host'"));
    const mismatch = step('pregate.mismatch', sceneChildTestCommand([mutant]));
    if (mismatch.exit !== 1 || !mismatch.output.includes('wrong-host') || !mismatch.output.includes('(fail) CHILD-HARNESS-BATCH-REMOTE-SPAWN-8-2')) {
      return simWorldFailure(mismatch.tail, 'Expected the execution-host assertion to fail');
    }
    // All seeds and engines check the same checkout. Publish one complete gate result
    // atomically in SimKit's per-run tmp directory, including failures.
    function typecheck(): GateHostStepRun {
      const argv = [process.execPath, 'run', 'scripts/ci-typecheck-changed.ts', '--local'];
      const { TMPDIR, ELANOUS_SIMKIT_RUN_ID } = process.env;
      if (!TMPDIR || !ELANOUS_SIMKIT_RUN_ID) return step('pregate.typecheck', argv);
      const dir = join(TMPDIR, 'remote-spawn-typecheck-' + ELANOUS_SIMKIT_RUN_ID);
      const receipt = join(dir, 'result.json');
      if (mkdirSync(dir, { recursive: true })) {
        const { exit, tail } = step('pregate.typecheck', argv);
        writeFileSync(receipt + '.tmp', JSON.stringify({ exit, tail }));
        renameSync(receipt + '.tmp', receipt);
        return { exit, tail };
      }
      const deadline = Date.now() + 300_000;
      while (!existsSync(receipt) && Date.now() < deadline) Bun.sleepSync(250);
      const result: GateHostStepRun = JSON.parse(readFileSync(receipt, 'utf8'));
      ctx.recorder.event('pregate.typecheck', { argv, shared: true, ...result });
      return result;
    }
    return runGateHostPregate(
      file => step('pregate.focused', sceneChildTestCommand([file])),
      typecheck,
    );
  },
}];
