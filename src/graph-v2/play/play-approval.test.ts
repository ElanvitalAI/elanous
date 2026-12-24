import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decideGraphApproval } from '../../graph-runner/runner.js';
import { parseAssumptions } from '../../ux-sim/simkit/assumptions.js';
import { playWeave } from './play.js';

test('a recorded approval resumes only its Play and is consumed once under concurrent requests', async () => {
  const root = mkdtempSync(join(tmpdir(), 'play-approval-'));
  try {
    const fixtures = join(import.meta.dir, 'fixtures');
    const yaml = readFileSync(join(fixtures, 'weave-play-demo.yaml'), 'utf8');
    const stored = parseAssumptions(readFileSync(join(fixtures, 'weave-play-demo.play.yaml'), 'utf8'));
    const initial = await playWeave({ root, yaml, stored });
    if (!initial.ok) throw new Error(initial.error);
    expect(initial.play.status).toBe('needs-human');
    expect(initial.play.outputs).toEqual([]);
    const dir = join(root, 'weave-play', initial.play.playId);
    const record = JSON.parse(readFileSync(join(dir, 'play.json'), 'utf8')) as { runGraphId: string };
    const ledger = readFileSync(join(dir, 'play.jsonl'), 'utf8');
    const missing = await playWeave({ root, yaml, continuePlayId: initial.play.playId });
    expect(missing).toEqual({ ok: false, error: `approval-decision-missing: run=${initial.play.runId} node=approve-post visit=1` });
    expect(readFileSync(join(dir, 'play.jsonl'), 'utf8')).toBe(ledger);
    const approved = decideGraphApproval(record.runGraphId, initial.play.runId, 'approved', 'person', join(dir, 'state'),
      { nodeId: 'approve-post', visit: 1 });
    expect(approved.pending?.decision).toBe('approved');
    const outcomes = await Promise.all([
      playWeave({ root, yaml, continuePlayId: initial.play.playId }),
      playWeave({ root, yaml, continuePlayId: initial.play.playId }),
    ]);
    const success = outcomes.filter(result => result.ok);
    expect(success).toHaveLength(1);
    expect(outcomes.filter(result => !result.ok)).toEqual([{ ok: false, error: 'approval-already-used' }]);
    if (!success[0]?.ok) throw new Error('missing successful continuation');
    expect(success[0].play.status).toBe('done');
    expect(success[0].play.outputs.filter(output => output.kind === 'message')).toHaveLength(1);
    expect(success[0].play.steps.filter(step => step.type === 'node-enter' && step.node === 'notify')).toHaveLength(1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);

test('a breakpoint after an approved node continues only once under concurrent requests', async () => {
  const root = mkdtempSync(join(tmpdir(), 'play-approved-breakpoint-'));
  try {
    const fixtures = join(import.meta.dir, 'fixtures');
    const yaml = readFileSync(join(fixtures, 'weave-play-demo.yaml'), 'utf8');
    const stored = parseAssumptions(readFileSync(join(fixtures, 'weave-play-demo.play.yaml'), 'utf8'));
    const first = await playWeave({ root, yaml, stored, stopBefore: 'notify' });
    if (!first.ok) throw new Error(first.error);
    expect(first.play.status).toBe('needs-human');
    const dir = join(root, 'weave-play', first.play.playId);
    const record = JSON.parse(readFileSync(join(dir, 'play.json'), 'utf8')) as { runGraphId: string };
    decideGraphApproval(record.runGraphId, first.play.runId, 'approved', 'person', join(dir, 'state'),
      { nodeId: 'approve-post', visit: 1 });
    const paused = await playWeave({ root, yaml, continuePlayId: first.play.playId, stopBefore: 'notify' });
    if (!paused.ok) throw new Error(paused.error);
    expect(paused.play.status).toBe('paused');
    expect(paused.play.pausedAt).toBe('notify');
    expect(paused.play.outputs).toEqual([]);
    const outcomes = await Promise.all([
      playWeave({ root, yaml, continuePlayId: first.play.playId }),
      playWeave({ root, yaml, continuePlayId: first.play.playId }),
    ]);
    const success = outcomes.filter(result => result.ok);
    expect(success).toHaveLength(1);
    expect(outcomes.filter(result => !result.ok)).toEqual([{ ok: false, error: 'play-already-continuing' }]);
    if (!success[0]?.ok) throw new Error('missing successful breakpoint continuation');
    expect(success[0].play.status).toBe('done');
    expect(success[0].play.outputs.filter(output => output.kind === 'message')).toHaveLength(1);
    expect(success[0].play.steps.filter(step => step.type === 'node-enter' && step.node === 'notify')).toHaveLength(1);
    const rows = readFileSync(join(dir, 'play.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line) as { kind: string; status?: string });
    expect(rows.filter(row => row.kind === 'result' && row.status === 'done')).toHaveLength(1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);
