import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { HAND_RESPONSE_ACTIONS } from '../../../../scripts/release-loop/hand-response-node.js';
import { releaseSteps } from '../../../release-loop/release-graph-exec.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { readGraphFile } from '../../../graph-v2/graph-document.js';

export function refusalFailures(hand: { status: number | null }, graph: { status: number | null }): string[] {
  const failures: string[] = [];
  if (hand.status !== 1) failures.push(`hand: expected exit 1 for unregistered trigger, observed ${hand.status}`);
  if (graph.status !== 1) failures.push(`release: expected exit 1 for unregistered trigger, observed ${graph.status}`);
  return failures;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-48364', title: 'An unregistered rail cannot complete a release request',
  async run(ctx) {
    const root = join(ctx.universeRoot, `rail-${ctx.engine}-${ctx.seed}`);
    mkdirSync(root, { recursive: true });
    const cli = join(root, 'rail-cli');
    const helper = join(process.cwd(), 'src/instance/spawn-elanous.ts');
    writeFileSync(cli, `#!/usr/bin/env bun\nimport { spawnElanousSync } from ${JSON.stringify(helper)};\nconst result = spawnElanousSync([${JSON.stringify(`--test=${root}`)}, ...process.argv.slice(2)], { stateDir: ${JSON.stringify(root)}, encoding: 'utf8' });\nprocess.stdout.write(result.stdout ?? ''); process.stderr.write(result.stderr ?? ''); process.exit(result.status ?? 1);\n`);
    chmodSync(cli, 0o755);
    const env = { ...process.env, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_BIN: cli };
    const action = HAND_RESPONSE_ACTIONS.find(name => name.endsWith('-rail-now'))!;
    const graphId = readGraphFile('graphs/release/release-loop.yaml').graph_id;
    const context = { graphId, nodeId: action, runId: 'scene', input: { version: '0.4.27', previousVersion: '0.4.26' }, nodeInput: { apply: true, approvedAction: action, hosts: ['aws1'] }, outputs: {} };
    const hand = spawnSync('bun', ['scripts/release-loop/hand-response-node.ts', action], { env: { ...env, ELANOUS_GRAPH_CONTEXT: JSON.stringify(context) }, encoding: 'utf8', timeout: 30000 });
    const step = releaseSteps('0.4.27', { rehearsalAt: '2027-01-01T00:00:00Z', cutAt: '2027-01-01T01:00:00Z', publishAt: '2027-01-01T02:00:00Z' }, { notesFile: join(root, 'notes.md'), prepDir: join(root, 'prep') }, { cli, railHqHost: 'local', pregateHosts: [] }).find(s => s.id === 'rail');
    const graph = spawnSync('sh', ['-c', step?.cmd ?? 'exit 127'], { env, encoding: 'utf8', timeout: 30000 });
    const failures = refusalFailures(hand, graph);
    return failures.length ? simWorldFailure(failures.join('\u2028'), 'unregistered rail') : { ok: true };
  },
}];
