import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { playDir } from '../../../graph-v2/play/play.js';
import { loadWeavePlayPolicy } from '../../../graph-v2/play/policy.js';
import { handleWeavePlay } from '../../../nexus/api/weave-play-api.js';
import { WEAVE_PLAY_ROUTES, type PlayRequest, type PlayResponse } from '../../../nexus/api/weave-play-wire.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';
import { parseAssumptions } from '../../simkit/assumptions.js';

const repo = resolve(import.meta.dir, '../../../..');
const demo = 'weave-play-demo';
const fixture = join(repo, 'src/graph-v2/play/fixtures', demo);
const receipt = (root: string, playId: string) =>
  JSON.parse(readFileSync(join(playDir(root, playId), 'receipt.json'), 'utf8')) as {
    playId: string; outputsHash: string; path: string[];
  };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEAVE-PLAY-CLI',
  title: 'Terminal Play and daemon Play agree on the receipt and reject invalid requests before starting',
  async run(ctx) {
    const cliRoot = join(ctx.universeRoot, 'play-cli');
    const daemonRoot = join(ctx.universeRoot, 'play-daemon');
    mkdirSync(cliRoot, { recursive: true });
    const policy = loadWeavePlayPolicy();
    const file = `${fixture}.yaml`;
    const yaml = readFileSync(file, 'utf8');
    const assumptions = parseAssumptions(readFileSync(`${fixture}.play.yaml`, 'utf8'));
    const cli = (root: string, ...flags: string[]) => simCli(['graph', 'play', file, ...flags], {
      mode: 'spawn', allowPaths: [['graph', 'play']], stateRoot: root, cwd: repo,
    });
    const daemon = async (input: PlayRequest) => {
      const response = await handleWeavePlay('POST', WEAVE_PLAY_ROUTES.play(demo),
        new Request('data:,', { method: 'POST', body: JSON.stringify({ yaml, assumptions, ...input }) }), { root: daemonRoot });
      return await response.json() as PlayResponse;
    };
    const parity = async (input: PlayRequest, flags: string[], status: 'needs-human' | 'paused') => {
      const [terminal, expected] = await Promise.all([cli(cliRoot, ...flags), daemon(input)]);
      if (terminal.exitCode !== 0) throw new Error(terminal.stderr.trim());
      const actual = JSON.parse(terminal.stdout) as PlayResponse & { outputsHash: string };
      if (!actual.ok || !expected.ok) throw new Error(JSON.stringify({ actual, expected }));
      const daemonReceipt = receipt(daemonRoot, expected.play.playId);
      const cliReceipt = receipt(cliRoot, actual.play.playId);
      const { playId: _daemonId, ...daemonStable } = daemonReceipt;
      const { playId: _cliId, ...cliStable } = cliReceipt;
      const normalizeEdges = (result: typeof expected) => result.edges?.rows.map(({ playId: _id, ...row }) => row);
      return {
        hash: actual.outputsHash,
        matches: /^[a-f0-9]{64}$/.test(actual.outputsHash) && actual.outputsHash === daemonReceipt.outputsHash
          && JSON.stringify(cliStable) === JSON.stringify(daemonStable),
        status: actual.play.status === status && expected.play.status === status,
        result: JSON.stringify(actual.play.outputs) === JSON.stringify(expected.play.outputs)
          // No play decides for the person: both ways wait at the approval (#50855), and nothing was sent.
          && [actual, expected].every(({ play }) => play.pausedAt === input.stopBefore
            && (status === 'paused' || cliReceipt.path.at(-1) === 'approve-post'))
          && [...actual.play.outputs, ...expected.play.outputs].every(output => output.kind !== 'message')
          && (input.from === undefined || actual.play.steps[0]?.type === 'node-enter' && actual.play.steps[0].node === input.from),
        edges: actual.edges?.count === input.edges?.count && actual.edges?.seed === input.edges?.seed
          && JSON.stringify(normalizeEdges(actual)) === JSON.stringify(normalizeEdges(expected)),
        outside: actual.play.costUsd + expected.play.costUsd + actual.play.llmCalls.live + expected.play.llmCalls.live,
      };
    };
    const whole = await parity({}, [], 'needs-human');
    const alternate = assumptions.sets.find(set => set.name !== assumptions.default);
    if (!alternate) throw new Error('Play demo needs a second assumption set');
    const edges = { count: policy.edges.defaultCount, seed: ctx.seed };
    const partial = await parity({ set: alternate.name, from: 'worth-posting', stopBefore: 'approve-post', edges },
      ['--set', alternate.name, '--from', 'worth-posting', '--stop-before', 'approve-post', '--edges', String(edges.count), '--seed', String(edges.seed)], 'paused');

    const refused = await Promise.all(([
      ['--universe', 'test', 'universe-refused'],
      ['--from', 'no-such-node', 'unknown-node'],
      ['--edges', String(policy.edges.maxCount + 1), 'edge-count-over-cap'],
    ] as const).map(async ([flag, value, reason]) => {
      const root = join(ctx.universeRoot, `refused${flag}`);
      mkdirSync(root);
      const result = await cli(root, flag, value);
      const playStarted = existsSync(dirname(playDir(root, demo)));
      // A server without an operating config says so first; the refusal itself is one line.
      const message = result.stderr.trim().split('\n').filter(line => !line.startsWith('[test-isolation] ')).join('\n');
      return {
        message,
        ok: result.exitCode === 1 && result.stdout === '' && !message.includes('\n')
          && message.startsWith(`graph play: ${reason}:`) && !playStarted,
      };
    }));
    const actual = { whole, partial, refused };
    ctx.recorder.event('graph.weave-play-cli', actual);
    const ok = [whole, partial].every(result => result.matches && result.status && result.result && result.edges && result.outside === 0)
      && whole.hash === '4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945'
      && partial.hash === '4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945'
      && refused.every(result => result.ok);
    return ok ? { ok: true } : { ok: false, reason: 'CLI and daemon Play contract failed', diff: JSON.stringify(actual) };
  },
}];
