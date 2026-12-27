import { chmodSync, closeSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { userHomeDir } from '../../../instance/resolve.js';
import { readGraphFile } from '../../../graph-v2/graph-document.js';
import { join, resolve } from 'node:path';
import { Command } from 'commander';
import { isDeepStrictEqual } from 'node:util';
import { loadOpsWorkPolicy, readOpsHeader } from '../../../kit/ops-work/index.js';
import { runOpsStep } from '../../../kit/ops-work/step.js';
import { ensureLoopLogsDir, LoopLogTargetError, openLoopLogFile } from '../../../loops/loop-log.js';
import type { SimWorldScenario } from '../types.js';

const ID = 'LOOP-LOG-STATE-ROOT-SYMLINK';

function linkedState(root: string) {
  mkdirSync(root, { recursive: true });
  const target = mkdtempSync(join(realpathSync(userHomeDir()), 'loop-log-sim-'));
  const alias = join(root, 'state-link');
  symlinkSync(target, alias);
  return { target, alias, logs: join(target, 'loop-logs') };
}

function rejection(run: () => void): string {
  try { run(); }
  catch (error) {
    if (error instanceof LoopLogTargetError) return error.message;
    throw error;
  }
  return 'accepted';
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: ID,
  title: 'An owned state root link creates loop-logs at the real path',
  async run(ctx) {
    const { alias, target, logs } = linkedState(join(ctx.universeRoot, 'core'));
    try {
      const actual = ensureLoopLogsDir(alias);
      const created = existsSync(logs) && lstatSync(logs).isDirectory();
      ctx.recorder.event('loop-log.root-resolved', { resolved: actual === logs, created });
      return actual === logs && created
        ? { ok: true }
        : { ok: false, reason: 'loop-logs missing at real path', diff: `expected ${logs}, got ${actual}, created=${created}` };
    } finally { rmSync(target, { recursive: true, force: true }); }
  },
}, {
  id: `${ID}-EDGES`,
  title: 'An unsafe target or log link is refused',
  async run(ctx) {
    const { alias, target, logs } = linkedState(join(ctx.universeRoot, 'edges'));
    let fileTarget: string | undefined;
    try {
      chmodSync(target, 0o770);
      const group = rejection(() => ensureLoopLogsDir(alias));
      const groupCreatedLogs = existsSync(logs);
      chmodSync(target, 0o700);

      const outside = join(ctx.universeRoot, 'outside');
      mkdirSync(outside);
      symlinkSync(outside, logs);
      const leaf = rejection(() => ensureLoopLogsDir(alias));

      const fileState = linkedState(join(ctx.universeRoot, 'file-edge'));
      fileTarget = fileState.target;
      ensureLoopLogsDir(fileState.alias);
      const sentinel = join(outside, 'sentinel');
      writeFileSync(sentinel, 'untouched');
      const log = join(fileState.alias, 'loop-logs', 'example.log');
      symlinkSync(sentinel, log);
      const file = rejection(() => closeSync(openLoopLogFile(log)));
      ctx.recorder.event('loop-log.unsafe-targets', { group, leaf, file });

      const ok = group.includes('writable by group/others') && !groupCreatedLogs
        && leaf.includes(`${logs} is not a real directory`)
        && file.includes('is a symlink')
        && readFileSync(sentinel, 'utf8') === 'untouched';
      return ok ? { ok: true } : { ok: false, reason: 'unsafe target checks differed', diff: JSON.stringify({ group, groupCreatedLogs, leaf, file }) };
    } finally {
      rmSync(target, { recursive: true, force: true });
      if (fileTarget) rmSync(fileTarget, { recursive: true, force: true });
    }
  },
}, {
  id: `${ID}-EVENT`,
  title: 'The rail trigger-register node records rc 0 with a linked state root',
  async run(ctx) {
    let stateTarget: string | undefined;
    const priorConfig = process.env.ELANOUS_CONFIG_DIR;
    delete process.env.ELANOUS_CONFIG_DIR;
    try {
      const { registerTriggerCommands } = await import('../../../loops/trigger-cli.js');
      const { listTriggers, openTriggerRegistry } = await import('../../../loops/trigger-registry.js');
      const runtime = resolve(import.meta.dir, '../../../..');
      const doc = readGraphFile(join(runtime, 'graphs/ops/rail.yaml')) as Record<string, unknown> & {
        graph_id: string;
        nodes: Array<{ node_id: string; input: Record<string, unknown> }>;
      };
      const nodeId = 'trigger-register';
      const node = doc.nodes.find(candidate => candidate.node_id === nodeId);
      if (!node) return { ok: false, reason: 'rail has no trigger-register node', diff: nodeId };
      const { alias, target, logs } = linkedState(join(ctx.universeRoot, 'event'));
      stateTarget = target;
      const root = join(ctx.universeRoot, 'new-board');
      const triggers = join(root, 'graphs', 'triggers');
      const owner = join(root, 'graphs', 'loop-agents', 'sim-owner');
      mkdirSync(triggers, { recursive: true });
      mkdirSync(owner, { recursive: true });
      writeFileSync(join(owner, 'agent.yaml'), 'id: sim-owner\n');
      const invalid = join(triggers, 'invalid.yaml');
      writeFileSync(invalid, 'graph_id: invalid\nloop: {}\n');

      const register = (runId: string) => runOpsStep({
        graphId: doc.graph_id, runId, nodeId, input: {}, nodeInput: node.input,
      }, doc, {
        header: readOpsHeader(doc).header,
        policy: loadOpsWorkPolicy(),
        vars: { stateRoot: alias, seatState: join(ctx.universeRoot, 'seat-state'), runtime },
        env: { NODE_ENV: 'test', ELANOUS_ACTOR: 'cron:rail-regular-2h' },
        now: () => new Date(),
        shell: async (body, { env }) => {
          if (body.trim() !== 'ELANOUS_TRACK=OP eln loop trigger register --update') {
            throw new Error(`Unexpected rail registration command: ${body}`);
          }
          const cli = new Command().exitOverride();
          registerTriggerCommands(cli.command('loop'), {
            root, stateRoot: env.OPS_STATE_ROOT, reconcileTabs: async () => {},
          });
          const priorExit = process.exitCode ?? 0;
          const priorLog = console.log;
          const priorError = console.error;
          const stdout: string[] = [];
          const stderr: string[] = [];
          try {
            process.exitCode = 0;
            console.log = (...args: unknown[]) => { stdout.push(args.join(' ')); };
            console.error = (...args: unknown[]) => { stderr.push(args.join(' ')); };
            await cli.parseAsync(body.trim().split(/\s+/).slice(2), { from: 'user' });
            return { rc: Number(process.exitCode), stdout: stdout.join('\n'), stderr: stderr.join('\n'), timedOut: false };
          } finally {
            process.exitCode = priorExit;
            console.log = priorLog;
            console.error = priorError;
          }
        },
      });
      // A refused declaration is the registration path that writes a guarded drift log.
      const refused = await register(`loop-log-drift-${ctx.seed}`);
      const audit = join(logs, 'elanous-loop-trigger-declaration-drift.log');
      const logged = existsSync(audit) && isDeepStrictEqual(JSON.parse(readFileSync(audit, 'utf8')).graphId, 'invalid');

      rmSync(invalid);
      writeFileSync(join(triggers, 'new-board-trigger.yaml'), [
        'graph_id: new-board-trigger',
        "supervisors: [{ ref: 'loop:sim-owner@1', role: primary, scope: run }]",
        'loop:',
        '  owner: OP',
        "  trigger: { cron: '*/5 * * * *' }",
        '  goal: { kind: file-mtime, path: new-board.done }',
        '',
      ].join('\n'));
      const result = await register(`loop-log-new-board-${ctx.seed}`);
      const db = openTriggerRegistry(alias, root);
      let ids: string[];
      try { ids = listTriggers(db).map(row => row.graphId); }
      finally { db.close(); }

      ctx.recorder.event('rail.trigger-register', { refusedRc: refused.rc, logged, rc: result.rc, outcome: result.outcome, ids });
      return refused.rc === 1 && logged && result.rc === 0 && result.outcome === 'ok'
        && isDeepStrictEqual(ids, ['new-board-trigger'])
        ? { ok: true }
        : { ok: false, reason: 'rail registration or drift logging differed', diff: JSON.stringify({ refused, logged, result, ids }) };
    } finally {
      if (priorConfig !== undefined) process.env.ELANOUS_CONFIG_DIR = priorConfig;
      if (stateTarget) rmSync(stateTarget, { recursive: true, force: true });
    }
  },
}];
