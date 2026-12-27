import { createHash } from 'node:crypto';
import { stringify } from 'yaml';
import type { ScreenRecording } from '../../graph-v2/play/screen-recording.js';

/** A completed dry-run becomes one portable Play scenario, persisted with the provider result.
 * Live runs only expose redacted action placeholders and must never be relabeled as dry-runs. */
export function authorComputerUseScenario(run: {
  graphId: string; runId: string; nodeId: string; targetApp: string;
  lines: readonly string[]; frames: readonly string[];
}) {
  const { graphId, runId, nodeId, targetApp } = run;
  const id = `screen-${createHash('sha256').update(JSON.stringify([graphId, runId, nodeId])).digest('hex')}`;
  const recordings: ScreenRecording[] = [{ id, targetApp, mode: 'dry-run',
    lines: [...run.lines], frames: [...run.frames], inputsInjected: 0 }];
  const yaml = stringify({ apiVersion: 'elanous.dev/graph/v2',
    graph: { id, version: '1.0.0', layer: 'flow', purpose: 'Replay a recorded screen plan' },
    loop: { trigger: { events: ['unexpected-screen'] } },
    entry: 'screen', terminal: ['done', 'failed', 'needs-human'],
    nodes: [{ id: 'screen', type: 'computer-use', requires: 'computer-use.run@1',
      with: { goal: 'Replay the recorded screen plan', target_app: targetApp, mode: 'dry-run' } }],
    edges: [{ from: 'screen', on: 'outcome',
      map: { done: 'done', failed: 'failed', rejected: 'failed', 'needs-human': 'needs-human' } }],
  });
  return { id, source: { graphId, runId, nodeId }, yaml, recordings,
    expect: { outcome: 'done', lines: [...run.lines], inputsInjected: 0 } };
}
