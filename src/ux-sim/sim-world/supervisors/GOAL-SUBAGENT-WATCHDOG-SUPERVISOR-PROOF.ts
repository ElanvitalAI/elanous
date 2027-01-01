import { execFileSync } from 'node:child_process';
import { fakeEnv } from '../../simkit/fake-env.js';
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { superviseSubagent, loadWatchdogPolicy } from '../../../graph-runner/subagent-watchdog.js';
import type { SimWorldScenario } from '../types.js';
import { simWorldFailure } from '../types.js';

const cases = [
  ['SUBAGENT-WATCHDOG-DOOR', 'door'],
  ['GOAL-SUBAGENT-WATCHDOG-SUPERVISOR-PROOF', 'repeat'],
  ['SUBAGENT-WATCHDOG-TIMEOUT', 'timeout'],
  ['SUBAGENT-WATCHDOG-OUTPUT', 'output'],
  ['SUBAGENT-WATCHDOG-MEMORY', 'memory'],
  ['SUBAGENT-WATCHDOG-CANCEL', 'cancel'],
  ['SUBAGENT-WATCHDOG-UNQUIESCENT', 'unquiescent'],
  ['SUBAGENT-WATCHDOG-HEALTHY', 'healthy'],
] as const;
export const simWorldScenarios: readonly SimWorldScenario[] = cases.map(([id, edge]) => ({
  id, title: `Live subagent supervisor: ${edge}`, async run(ctx) {
    const root = ctx.universeRoot;
    if (edge === 'door') {
      try {
        execFileSync(process.execPath, [import.meta.path, root], { env: fakeEnv({ PATH: process.env.PATH,
          HOME: root, TMPDIR: root, ELANOUS_STATE_DIR: join(root, 'state'), ELANOUS_STATE_DIR_SOURCE: 'explicit' }) });
        return { ok: true };
      } catch (e) { return simWorldFailure(String(e), 'Expected the live body door to supervise repeated tools'); }
    }
    const policy = { ...loadWatchdogPolicy(), idle: 15, poll: 5, grace: 10, output: 128, heap: 100 };
    let attempts = 0, effects = 0, heap = 0;
    const parent = new AbortController();
    let error = '', resumed = false;
    const assert = (ok: unknown, why: string) => { if (!ok) throw new Error(why); };
    try {
      try {
        await superviseSubagent(async (args, opts) => {
          attempts++;
          const tool = opts.buildChildToolCatalog!(root).dispatch;
          if (attempts > 1) {
            resumed = String(args.prompt).includes('Resume from checkpoint:') && readFileSync(join(root, 'effect.txt'), 'utf8') === 'completed';
            return { output: 'Recovered with existing implementation intact' };
          }
          await tool('Write', { path: 'effect.txt' });
          if (edge === 'unquiescent') return new Promise(() => {});
          if (edge === 'timeout' || edge === 'memory') {
            if (edge === 'memory') heap = policy.heap + 1;
            return new Promise((_resolve, reject) => opts.signal!.addEventListener('abort', () => reject(opts.signal!.reason), { once: true }));
          }
          if (edge === 'cancel') { parent.abort(); await tool('Write', { path: 'forbidden' }); }
          if (edge === 'repeat') for (let i = 0; i < 7; i++) await tool('Read', { path: 'same' });
          if (edge === 'output') for (let i = 0; i < 4; i++) await tool('Read', { path: `large-${i}` });
          return { output: 'Done' };
        }, { prompt: 'Implement the cell' }, { signal: parent.signal, cwd: root,
          buildChildToolCatalog: () => ({ specs: [], workingDirectory: root, dispatch: async (name) => {
            effects++;
            if (name === 'Write') writeFileSync(join(root, 'effect.txt'), 'completed');
            return edge === 'output' && name === 'Read' ? 'x'.repeat(policy.output + 1) : 'ok';
          } }),
        }, root, policy, () => heap);
      } catch (e) { error = String(e); }
      const kpi = JSON.parse(readFileSync(join(root, 'watchdog-kpi.json'), 'utf8'));
      if (edge === 'healthy' || edge === 'cancel') {
        assert(attempts === 1 && effects === 1, 'Healthy/cancelled work was replayed');
        assert(edge === 'cancel' ? !!error : !error, 'Cancellation outcome missing');
        assert(kpi.stuck === 0, 'Healthy work counted as stuck');
      } else {
        const rows = readFileSync(join(root, 'watchdog.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
        ctx.recorder.event('watchdog-actions', { rows, kpi });
        assert(rows.slice(0, 3).map(r => r.action).join(',') === 'nudge,compact,restart', 'Missing graded recovery');
        if (edge === 'unquiescent') {
          assert(attempts === 1 && error.includes('not quiescent') && rows.at(-1).action === 'escalate', 'Unquiescent writer restarted');
          assert(kpi.recovered === 0, 'False recovery');
        } else {
          assert(!error && resumed && attempts === 2 && kpi.recoveredRate === 1, `Checkpoint recovery failed: ${error}`);
          // One write, then the same read until its answer was the same `repeats` times. The notice, the compaction and the restart each take one
          // more read, because only its answer shows whether anything moved. Nothing runs after the restart.
          if (edge === 'repeat') assert(effects === 1 + policy.repeats + 2, 'Repeated effects were executed past the threshold: ' + effects);
          if (edge === 'output') assert(readFileSync(join(root, 'watchdog-output.txt'), 'utf8').length > policy.output, 'Compaction lost output');
        }
      }
      return { ok: true };
    } catch (e) { return simWorldFailure(String(e), 'Expected live watchdog recovery and bounded effects'); }
  },
}));

// Integration mutation: bypassing superviseSubagent in body-handler must turn this RED.
if (import.meta.main) {
  const { graphSubagentDoor } = await import('../../../graph-runner/body-handler.js');
  const root = process.argv[2]!;
  writeFileSync(join(root, 'cell.txt'), 'completed implementation');
  let attempts = 0;
  const door = graphSubagentDoor(async (args, opts) => {
    if (++attempts > 1) {
      if (!String(args.prompt).includes('Resume from checkpoint:')) throw new Error('Missing restart checkpoint');
      return { output: 'Recovered' };
    }
    const catalog = opts.buildChildToolCatalog!(root);
    for (let i = 0; i < 7; i++) await catalog.dispatch('Read', { file_path: 'cell.txt' });
    return { output: 'Unsupervised' };
  }, { name: 'fake', defaultModel: 'fake', available: () => false, async *chat() {} }, {}, () => 1);
  const result = await door({ body: 'subagent', door: 'subagent', goal: 'Read cell.txt', workdir: root,
    artifactsDir: root, env: {}, handoffIn: null, handoffRef: null, timeoutMs: 30000, runId: 'sim', node: 'make' });
  const artifact = readdirSync(root).find(name => name.startsWith('watchdog-'));
  if (result.ended !== 'ok' || attempts !== 2 || !artifact) throw new Error(JSON.stringify({ result, attempts }));
  const rows = readFileSync(join(root, artifact, 'watchdog.jsonl'), 'utf8');
  if (!rows.includes('restart')) throw new Error('No recovery rows');
}
