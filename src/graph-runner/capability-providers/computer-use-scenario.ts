import { createHash, randomUUID } from 'node:crypto';
import { linkSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stringify } from 'yaml';
import type { ScreenRecording } from '../../graph-v2/play/screen-recording.js';
import { screenLedgerPolicy } from '../../rtcu/screen-ledger-policy.js';

export type LiveScreenAction = { kind: 'click'; x: number; y: number } | { kind: 'person-types' };

/** Keep only supported targets; typed text is never part of a replay. */
export function liveScreenAction(line: string): LiveScreenAction | undefined {
  const click = /^click\s+(-?\d+)\s+(-?\d+)$/i.exec(line.trim());
  if (click) {
    const x = Number(click[1]), y = Number(click[2]);
    if (Number.isSafeInteger(x) && Number.isSafeInteger(y)) return { kind: 'click', x, y };
    return;
  }
  const verb = line.trim().split(/\s+/, 1)[0] ?? '';
  if (screenLedgerPolicy.typeVerbs.some(value => value.toLowerCase() === verb.toLowerCase()))
    return { kind: 'person-types' };
}

/** A live run is a new execution, not a dry-run recording. Every click asks for approval;
 * typed input is entered by the person and is never serialized. */
export function authorLiveComputerUseScenario(run: {
  graphId: string; runId: string; nodeId: string; targetApp: string; actions: readonly LiveScreenAction[];
}) {
  const { graphId, runId, nodeId, targetApp, actions } = run;
  const id = `screen-${createHash('sha256').update(JSON.stringify([graphId, runId, nodeId])).digest('hex')}`;
  const nodes: Record<string, unknown>[] = [];
  const edges: Record<string, unknown>[] = [];
  actions.forEach((action, i) => {
    const approval = `approve-${i + 1}`;
    const click = `click-${i + 1}`;
    const next = i + 1 < actions.length ? `approve-${i + 2}` : 'done';
    const question = action.kind === 'click'
      ? `Review the target at ${action.x}, ${action.y} in ${targetApp}. Run this click?`
      : 'Enter the required text yourself, then continue.';
    nodes.push({ id: approval, type: 'hitl', with: { approval: question }, hitl: { options: [
      { key: 'y', exit: 'approved' }, { key: 'N', exit: 'rejected', default: true },
    ] } });
    edges.push({ from: approval, on: 'outcome', map: { approved: action.kind === 'click' ? click : next, rejected: 'failed' } });
    if (action.kind === 'click') {
      nodes.push({ id: click, type: 'computer-use', requires: 'computer-use.run@1',
        with: { goal: `Click at ${action.x} ${action.y}`, target_app: targetApp, mode: 'drive',
          screen_target: { x: action.x, y: action.y } } });
      edges.push({ from: click, on: 'outcome', map: { done: next, failed: 'failed', rejected: 'failed', 'needs-human': 'needs-human' } });
    }
  });
  const yaml = stringify({ apiVersion: 'elanous.dev/graph/v2',
    graph: { id, version: '1.0.0', layer: 'flow', purpose: 'Repeat a reviewed screen task' },
    entry: 'approve-1', terminal: ['done', 'failed', 'needs-human'], nodes, edges });
  return { id, source: { graphId, runId, nodeId }, mode: 'live' as const, targetApp, actions: [...actions], yaml };
}

type ScenarioSource = { graphId: string; runId: string; nodeId: string };
const scenarioFile = (root: string, source: ScenarioSource) => join(root, 'computer-use', 'scenarios',
  `${createHash('sha256').update(JSON.stringify([source.graphId, source.runId, source.nodeId])).digest('hex')}.json`);

/** Store only the server-generated scenario; a client-returned card never supplies executable YAML. */
export function keepLiveComputerUseScenario(root: string, scenario: ReturnType<typeof authorLiveComputerUseScenario>): void {
  const file = scenarioFile(root, scenario.source);
  mkdirSync(join(root, 'computer-use', 'scenarios'), { recursive: true, mode: 0o700 });
  const content = JSON.stringify(scenario);
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, content, { flag: 'wx', mode: 0o600 });
    try { linkSync(tmp, file); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || readFileSync(file, 'utf8') !== content) throw error;
    }
  } finally {
    try { unlinkSync(tmp); } catch { /* A failed temporary write leaves nothing to remove. */ }
  }
}

/** A missing, damaged or mismatched scenario is never treated as a valid recording. */
export function readLiveComputerUseScenario(root: string, source: ScenarioSource): string | undefined {
  try {
    const value = JSON.parse(readFileSync(scenarioFile(root, source), 'utf8')) as ReturnType<typeof authorLiveComputerUseScenario>;
    if (value.mode !== 'live' || value.source?.graphId !== source.graphId || value.source?.runId !== source.runId
      || value.source?.nodeId !== source.nodeId || typeof value.targetApp !== 'string' || !value.targetApp.trim()
      || !Array.isArray(value.actions) || !value.actions.length) return undefined;
    const actions: LiveScreenAction[] = [];
    for (const action of value.actions) {
      if (!action || typeof action !== 'object') return undefined;
      if (action.kind === 'person-types' && Object.keys(action).length === 1) actions.push({ kind: 'person-types' });
      else if (action.kind === 'click' && Object.keys(action).length === 3
        && Number.isSafeInteger(action.x) && Number.isSafeInteger(action.y)) actions.push({ kind: 'click', x: action.x, y: action.y });
      else return undefined;
    }
    const expected = authorLiveComputerUseScenario({ ...source, targetApp: value.targetApp, actions });
    return value.id === expected.id && value.yaml === expected.yaml ? expected.yaml : undefined;
  } catch { return undefined; }
}

/** A completed dry-run becomes one portable Play scenario, persisted with the provider result.
 * Live runs only expose redacted action placeholders and must never be relabeled as dry-runs. */
export function authorComputerUseScenario(run: {
  graphId: string; runId: string; nodeId: string; targetApp: string;
  lines: readonly string[]; frames: readonly string[];
}) {
  const { graphId, runId, nodeId, targetApp } = run;
  const id = `screen-${createHash('sha256').update(JSON.stringify([graphId, runId, nodeId])).digest('hex')}`;
  // The preview has no reliable field classification, so no typed value is safe to persist.
  const lines = run.lines.map(line => {
    const verb = line.trim().split(/\s+/, 1)[0]!;
    return screenLedgerPolicy.typeVerbs.some(v => v.toLowerCase() === verb.toLowerCase())
      ? `${verb} [redacted]` : line;
  });
  const recordings: ScreenRecording[] = [{ id, targetApp, mode: 'dry-run',
    lines, frames: [...run.frames], inputsInjected: 0 }];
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
    expect: { outcome: 'done', lines: [...lines], inputsInjected: 0 } };
}
