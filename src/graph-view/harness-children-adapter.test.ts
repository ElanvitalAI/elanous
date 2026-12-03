// GRAPH-VIEW-ADAPTER-HARNESS-CHILDREN (0.4.12 · P1):
// Verifies projection of harness child lifecycles, retry rounds, model-selection decisions,
// and `llm.call` events (structured observations + raw debug ledger rows) into canonical
// `graph.view` events compatible with `projectGraphLoopViews`, `renderGraphViewInline`, and
// `renderGraphViewDetail` (개정 4/5).

import { describe, expect, test } from 'bun:test';
import {
  HARNESS_CHILD_STAGES,
  createHarnessChildrenGraphViewAdapter,
  normalizeHarnessChildStage,
  projectHarnessChildrenObservations,
  projectHarnessLedgerLogRows,
  type HarnessChildObservation,
  type HarnessLedgerLogRow,
} from './harness-children-adapter.js';
import { projectGraphLoopViews } from './model.js';
import { renderGraphViewInline } from './render.js';
import { isHarnessChild, renderGraphViewDetail } from './detail.js';

const T0 = Date.parse('2026-12-01T00:00:00.000Z');
const at = (sec: number) => T0 + sec * 1000;

describe('GRAPH-VIEW-ADAPTER-HARNESS-CHILDREN — structured observation projection', () => {
  test('projects parent harness, child pre-queued stages, retry rounds, ptyId, model select, and llm.call lanes', () => {
    const observations: HarnessChildObservation[] = [
      { kind: 'harness.started', harnessId: 'h1', at: at(0), lead: 'OP', title: 'ELN-QUEUE cells' },
      { kind: 'child.started', harnessId: 'h1', childId: 'h1-a', title: 'queue-state', provider: 'openai-codex', model: 'gpt-6-sol', ptyId: 'pty-h1-a', at: at(1), stage: 'plan' },
      { kind: 'child.stage', harnessId: 'h1', childId: 'h1-a', stage: 'impl', status: 'running', at: at(5) },
      { kind: 'llm.call', harnessId: 'h1', childId: 'h1-a', callId: 'call-1', status: 'running', provider: 'openai-codex', model: 'gpt-6-sol', stage: 'impl', at: at(6) },
      { kind: 'llm.call', harnessId: 'h1', childId: 'h1-a', callId: 'call-1', status: 'done', provider: 'openai-codex', model: 'gpt-6-sol', stage: 'impl', at: at(12), progress: 1 },
      { kind: 'child.stage', harnessId: 'h1', childId: 'h1-a', stage: 'test', status: 'done', at: at(15) },
      { kind: 'child.stage', harnessId: 'h1', childId: 'h1-a', stage: 'pr', status: 'done', at: at(20) },
      { kind: 'child.ended', harnessId: 'h1', childId: 'h1-a', status: 'done', at: at(21) },

      // Child B fails tests on round 1, then retries on round 2 with an updated model decision
      { kind: 'child.started', harnessId: 'h1', childId: 'h1-b', title: 'child-notice', model: 'glm-5', ptyId: 'pty-h1-b-r1', at: at(2), stage: 'plan' },
      { kind: 'model.selected', harnessId: 'h1', childId: 'h1-b', model: 'glm-5', reason: 'budget-tier', route: 'code', confidence: 0.9, at: at(3) },
      { kind: 'child.stage', harnessId: 'h1', childId: 'h1-b', stage: 'impl', status: 'done', at: at(10) },
      { kind: 'child.stage', harnessId: 'h1', childId: 'h1-b', stage: 'test', status: 'failed', at: at(18) },
      { kind: 'child.ended', harnessId: 'h1', childId: 'h1-b', status: 'failed', at: at(19) },

      // Round 2 retry of the same child title
      { kind: 'child.started', harnessId: 'h1', childId: 'h1-b', title: 'child-notice', model: 'claude-opus', ptyId: 'pty-h1-b-r2', at: at(25), stage: 'test' },
      { kind: 'model.selected', harnessId: 'h1', childId: 'h1-b', model: 'claude-opus', reason: 'retry-escalate', route: 'model', confidence: 0.95, at: at(26) },
      { kind: 'llm.call', harnessId: 'h1', childId: 'h1-b', callId: 'call-retry-1', status: 'failed', model: 'claude-opus', stage: 'test', at: at(27) },
      { kind: 'llm.call', harnessId: 'h1', childId: 'h1-b', callId: 'call-retry-1', status: 'running', model: 'claude-opus', stage: 'test', at: at(29), progress: 0.5 },
    ];

    const events = projectHarnessChildrenObservations(observations);
    const views = projectGraphLoopViews(events);
    const allViews = [...views.values()];

    const parent = views.get('h1')!;
    expect(parent.kind).toBe('harness');
    expect(parent.lead).toBe('OP');
    expect(parent.title).toBe('ELN-QUEUE cells');

    const childA = views.get('h1-a')!;
    expect(isHarnessChild(childA)).toBe(true);
    expect(childA.parentLoopId).toBe('h1');
    expect(childA.parentNode).toBeUndefined();
    expect(childA.ptyId).toBe('pty-h1-a');
    expect(childA.status).toBe('done');
    expect(childA.stages.map((s) => s.id)).toEqual([...HARNESS_CHILD_STAGES]);
    expect(childA.stages.every((s) => s.status === 'done')).toBe(true);
    expect(childA.workers[0]).toMatchObject({ id: 'call-1', model: 'openai-codex/gpt-6-sol', stage: 'impl', status: 'done' });

    const childBR1 = views.get('h1-b')!;
    expect(childBR1.round).toBe(1);
    expect(childBR1.status).toBe('failed');
    expect(childBR1.decisions[0]).toMatchObject({ question: 'model select (budget-tier)', choice: 'glm-5', route: 'code' });

    const childBR2 = views.get('h1-b:r2')!;
    expect(isHarnessChild(childBR2)).toBe(true);
    expect(childBR2.round).toBe(2);
    expect(childBR2.ptyId).toBe('pty-h1-b-r2');
    expect(childBR2.lead).toBe('claude-opus');
    expect(childBR2.decisions[0]).toMatchObject({ question: 'model select (retry-escalate)', choice: 'claude-opus', route: 'model' });
    expect(childBR2.workers.find((w) => w.id === 'call-retry-1')?.retries).toBe(1);

    // Verify canonical 개정 4 inline rendering + 개정 5 child detail rendering work end-to-end
    const inline = renderGraphViewInline(parent, 100, { nowMs: at(35), views: allViews });
    expect(inline.join('\n')).toContain('ELN-QUEUE cells');
    expect(inline.join('\n')).toContain('queue-state');
    expect(inline.join('\n')).toContain('child-notice');
    expect(inline.join('\n')).toContain('(retry 1)');

    const childDetail = renderGraphViewDetail(childBR2, 80, 18, {
      nowMs: at(35),
      views: allViews,
      ptyScreen: ['$ bun test', '(pass) retry ok'],
    });
    expect(childDetail.join('\n')).toContain('child-notice');
    expect(childDetail.join('\n')).toContain('claude-opus');
    expect(childDetail.join('\n')).toContain('(pass) retry ok');
  });

  test('settle closes open children and folds harness into a single done line when all children pass', () => {
    const adapter = createHarnessChildrenGraphViewAdapter({ defaultLead: 'OP' });
    adapter.observe({ kind: 'harness.started', harnessId: 'h2', at: at(0), title: 'batch-2' });
    adapter.observe({ kind: 'child.started', harnessId: 'h2', childId: 'c1', title: 'cell-one', model: 'gpt-6-sol', at: at(1), stage: 'plan' });
    adapter.observe({ kind: 'child.stage', harnessId: 'h2', childId: 'c1', stage: 'impl', status: 'done', at: at(5) });
    adapter.observe({ kind: 'child.stage', harnessId: 'h2', childId: 'c1', stage: 'test', status: 'done', at: at(8) });
    adapter.observe({ kind: 'child.stage', harnessId: 'h2', childId: 'c1', stage: 'pr', status: 'done', at: at(10) });
    adapter.observe({ kind: 'child.checkpoint', harnessId: 'h2', childId: 'c1', checkpoint: 'pr:pregate', status: 'passed', actor: 'minim5', summary: 'light green', at: at(11) });
    adapter.settle(at(12));

    const views = projectGraphLoopViews(adapter.events);
    const parent = views.get('h2')!;
    const c1 = views.get('c1')!;
    expect(c1.status).toBe('done');
    expect(c1.checkpoints[0]).toEqual({ id: 'pr:pregate', status: 'passed', actor: 'minim5', summary: 'light green' });
    expect(parent.status).toBe('done');

    const folded = renderGraphViewInline(parent, 100, { nowMs: at(15), views: [...views.values()] });
    expect(folded.length).toBe(1);
    expect(folded[0]).toContain('✓ harness · batch-2');
  });
});

describe('GRAPH-VIEW-ADAPTER-HARNESS-CHILDREN — raw debug/eln ledger row projection', () => {
  test('folds harness.*, model.select, and llm.call log rows while ignoring unrelated categories', () => {
    const rows: HarnessLedgerLogRow[] = [
      { ts: new Date(at(0)).toISOString(), category: 'unrelated', event: 'noise', data: { foo: 'bar' } },
      { ts: new Date(at(1)).toISOString(), category: 'harness.queue', event: 'harness.started', data: { harnessId: 'h-log', lead: 'TC', title: '0.4.12 wave' } },
      { ts: new Date(at(2)).toISOString(), category: 'harness.frontdoor', event: 'detached-spawn', data: { harnessId: 'h-log', childId: 'seat-1', title: 'cell-x', childLlmProvider: 'grok', childLlmModel: 'grok-4.7', ptyId: 'pty-seat-1', stage: 'implement' } },
      { ts: new Date(at(3)).toISOString(), category: 'model.select', event: 'model-select', data: { harnessId: 'h-log', childId: 'seat-1', provider: 'grok', model: 'grok-4.7', tier: 'high', route: 'code' } },
      { ts: new Date(at(4)).toISOString(), category: 'llm.call', event: 'llm.call.start', data: { harnessId: 'h-log', childId: 'seat-1', callId: 'req-99', provider: 'grok', model: 'grok-4.7', stage: 'implement' } },
      { ts: new Date(at(9)).toISOString(), category: 'llm.call', event: 'llm.call.end', data: { harnessId: 'h-log', childId: 'seat-1', callId: 'req-99', provider: 'grok', model: 'grok-4.7', stage: 'implement', status: 'ok' } },
      { ts: new Date(at(12)).toISOString(), category: 'harness.queue', event: 'child.stage', data: { harnessId: 'h-log', childId: 'seat-1', stage: 'pregate', status: 'passed' } },
      { ts: new Date(at(15)).toISOString(), category: 'harness.queue', event: 'child-exit', data: { harnessId: 'h-log', childId: 'seat-1', status: 'ok' } },
    ];

    const views = projectGraphLoopViews(projectHarnessLedgerLogRows(rows));
    expect(views.get('h-log')?.title).toBe('0.4.12 wave');
    const child = views.get('seat-1')!;
    expect(child.lead).toBe('grok/grok-4.7');
    expect(child.ptyId).toBe('pty-seat-1');
    expect(child.status).toBe('done');
    expect(child.decisions[0]).toMatchObject({ question: 'model select (high)', choice: 'grok/grok-4.7' });
    expect(child.workers[0]).toMatchObject({ id: 'req-99', model: 'grok/grok-4.7', stage: 'impl', status: 'done' });
    expect(child.stages.find((s) => s.id === 'test')?.status).toBe('done');
  });

  test('normalizeHarnessChildStage maps canonical names and aliases deterministically', () => {
    expect(normalizeHarnessChildStage('plan')).toBe('plan');
    expect(normalizeHarnessChildStage('implement')).toBe('impl');
    expect(normalizeHarnessChildStage('pregate')).toBe('test');
    expect(normalizeHarnessChildStage('review')).toBe('pr');
    expect(normalizeHarnessChildStage('unknown-stage')).toBeNull();
  });
});
