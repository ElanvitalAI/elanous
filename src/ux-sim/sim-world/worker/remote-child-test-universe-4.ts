import { createHash } from 'node:crypto';
import { REMOTE_UNIVERSE_COMMAND } from '../../../worker/remote-universe.js';
import { runRemoteWithRedispatch } from '../../../worker/subagent-overflow.js';
import { loadSubagentScaleOutPolicy, placeSubagent, type SubagentEnvelope } from '../../../worker/subagent-scale-out.js';
import type { SimWorldScenario } from '../types.js';
import { universeWorld } from './remote-test-universe.js';

// The launcher runs this entry from the pinned tree. Only the fleet's {goal} slot carries the prompt.
const agentEntry = `
import { existsSync } from 'node:fs';
const [flag, state, command, option, goal] = process.argv.slice(2);
const env = process.env;
if (flag !== '--config-dir' || state !== env.ELANOUS_STATE_DIR || !existsSync(state)) process.exit(1);
if (command === 'config' && option === 'sync-test') process.exit(0);
if (command !== 'agent' || option !== '--json' || goal === undefined) process.exit(1);
console.log([env.ELANOUS_REMOTE_UNIVERSE, env.ELANOUS_SUBAGENT_DEPTH, env.ELANOUS_UNIVERSE_HEAD_SHA,
  env.ELANOUS_UNIVERSE_CONFIG_ID, new Bun.CryptoHasher('sha256').update(goal).digest('hex')].join('|'));
`;

const inputs = [
  ['empty', ''],
  ['representative', "Inspect the worker's output.\nKeep $HOME literal."],
  ['large', '0123456789abcdef'.repeat(2048)],
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REMOTE-CHILD-TEST-UNIVERSE-4',
  title: 'Overflow executes inherited-universe children across payload sizes',
  async run(ctx) {
    const policy = loadSubagentScaleOutPolicy();
    for (const kind of ['test', 'sim', 'prod'] as const) {
      for (const [size, prompt] of inputs) {
        const world = universeWorld(['worker'], agentEntry);
        const taskId = `${kind}-${size}`;
        try {
          const { stamp } = world.capture(kind);
          // Use a different ambient universe so dropping the stamp fails.
          const port = world.port(() => world.capture(kind === 'test' ? 'sim' : 'test'));
          // Exercise the live port's direct shell command with a control channel for prod.
          const envelope: SubagentEnvelope = {
            taskId, universe: stamp, fleetCapsule: kind === 'prod', description: '', prompt, subagentType: 'agent', depth: 0,
          };
          const placement = placeSubagent({
            envelope, localLive: 1, localCeiling: 1, hosts: await port.hosts(),
            tried: [], remoteLive: 0, remoteDispatched: 0, policy,
          });
          if (placement.kind !== 'remote' || placement.reason !== 'ceiling') {
            return { ok: false, reason: `${taskId} did not overflow`, diff: JSON.stringify(placement) };
          }
          const outcome = await runRemoteWithRedispatch({
            env: envelope, first: placement, policy, hosts: () => port.hosts(),
            runRemote: (env, host, target) => port.runRemote(env, host, target),
          });
          const digest = createHash('sha256').update(prompt).digest('hex');
          const expected = `${kind}|1|${stamp.headSha}|${stamp.configDirId}|${digest}`;
          const [call] = world.calls;
          const [record] = world.logs;
          const runLine = (record?.lines as string[] | undefined)?.find((line) => line.startsWith('run kind='));
          const launcher = call?.command === REMOTE_UNIVERSE_COMMAND;
          ctx.recorder.event('overflow-execution', {
            synthetic: true, taskId, kind, size, inputBytes: Buffer.byteLength(prompt),
            placement, outcome, launcher, runLine,
          });
          if (outcome.kind !== 'result' || outcome.ranOn !== placement.host || outcome.redispatches !== 0 ||
              !outcome.result.ok || outcome.result.output !== expected ||
              world.calls.length !== 1 || call?.host !== placement.host ||
              launcher !== (kind !== 'prod') || !call.stdin) {
            return { ok: false, reason: `${taskId} failed remote execution`, diff: JSON.stringify(outcome) };
          }
          if (world.logs.length !== 1 ||
            record?.taskId !== taskId || record.kind !== kind || record.exit !== 0 ||
            !runLine?.startsWith(`run kind=${kind} head=${stamp.headSha} base=${stamp.baseSha} patch=none config=${stamp.configDirId} state=`)
          ) {
            return { ok: false, reason: `${taskId} produced unexpected startup records`, diff: JSON.stringify(world.logs) };
          }
        } finally {
          world.done();
        }
      }
    }
    return { ok: true };
  },
}];
