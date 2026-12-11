import { describe, expect, test } from 'bun:test';
import { automationCron, automationMonthlyEstimate, automationNextRuns, automationSelectionFromCron, writePayload } from './automations-picker';
import { previewCron } from './cron-preview';
import { cronMatches } from '../../../../../../src/domains/cron-match';
import { workflowGraphTriggerPlan } from '../../../../../../src/graph-unify/wf-graph-trigger-plan';
import { parseWorkflowYaml } from '../../../../../../src/workflow-runtime/parser';
import { stringify } from 'yaml';
import { ScheduleTriggerEditor } from './ScheduleTriggerEditor';
import type { WorkflowDefinitionLike } from '../workflow-graph-layout';
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

const quarterHour = 15;
const nonDivisorMinutes = 7;
const hourMinutes = 60; // Source: one hour — the interval picker's hourly cron «0 * * * *».
const threeHourMinutes = 3 * hourMinutes; // Source: an interval in whole hours dividing a day «0 */3 * * *».

describe('automation picker', () => {
  test('seed 1 daily weekdays', () => {
    expect(automationCron({ kind: 'daily', days: [1, 2, 3, 4, 5], time: '09:30' })).toBe('30 9 * * 1,2,3,4,5');
  });
  test('seed 2 interval', () => {
    expect(automationCron({ kind: 'interval', minutes: quarterHour })).toBe('*/15 * * * *');
  });
  test('seed 3 daily weekend', () => {
    expect(automationCron({ kind: 'daily', days: [0, 6], time: '18:05' })).toBe('5 18 * * 0,6');
  });
  test('seed 3 projects selected cron into the existing graph trigger plan', () => {
    const cron = automationCron({ kind: 'daily', days: [0, 6], time: '18:05' })!;
    const plan = workflowGraphTriggerPlan({ name: 'fixture', description: 'fixture', nodes: [{ id: 'schedule', scheduleTrigger: { type: 'cron', cron, timezone: 'Asia/Seoul' } }] });
    expect(plan.cron).toBe('5 18 * * 0,6');
    expect(plan.timeZone).toBe('Asia/Seoul');
    expect(plan.sources).toEqual([{ kind: 'time', nodeId: 'schedule' }]);
  });
  test('seed 1 writes one schedule node without changing its neighbors', () => {
    const definition = { name: 'fixture', nodes: [{ id: 'clock', scheduleTrigger: { type: 'interval', interval: 3600000 } }, { id: 'task', bash: 'echo fixture' }] };
    const cron = automationCron({ kind: 'daily', days: [1, 2, 3, 4, 5], time: '09:30' })!;
    const updated = writePayload(definition, 'clock', { type: 'cron', cron, timezone: 'Asia/Seoul' });
    expect(updated.nodes?.[0]).toEqual({ id: 'clock', scheduleTrigger: { type: 'cron', cron: '30 9 * * 1,2,3,4,5', timezone: 'Asia/Seoul' } });
    expect(updated.nodes?.[1]).toEqual(definition.nodes[1]);
    expect(definition.nodes[0]?.scheduleTrigger?.type).toBe('interval');
  });
  test('seed 1 automation marker survives workflow YAML validation without marking legacy schedules', () => {
    const base = { name: 'fixture', description: 'fixture', nodes: [{ id: 'clock', scheduleTrigger: { type: 'interval', interval: 3600000 } }] };
    const chosen = writePayload(base, 'clock', { type: 'cron', cron: '0 9 * * 1,2,3,4,5', timezone: 'Asia/Seoul', automation: true });
    const parsed = parseWorkflowYaml(stringify(chosen));
    expect(parsed.ok).toBe(true);
    expect(parsed.workflow?.nodes[0]).toMatchObject({ scheduleTrigger: { automation: true } });
    const legacy = parseWorkflowYaml(stringify(base));
    expect(legacy.ok).toBe(true);
    expect(legacy.workflow?.nodes[0]).not.toHaveProperty('scheduleTrigger.automation');
  });
  test('seed 1 daily button saves only the selected schedule', async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const definition = { name: 'fixture', nodes: [{ id: 'clock', scheduleTrigger: { type: 'cron', cron: '0 0 * * *' } }, { id: 'other', bash: 'echo fixture' }] };
    const saved: { value?: WorkflowDefinitionLike } = {};
    let tree!: ReactTestRenderer;
    await act(async () => { tree = create(createElement(ScheduleTriggerEditor, { definition, nodeId: 'clock', onChange: next => { saved.value = next; } })); });
    try {
      const button = tree.root.findAllByType('button').find(item => item.children.includes('Use daily'))!;
      await act(async () => { button.props.onClick(); });
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 550)); }); // Source: ScheduleTriggerEditor AUTO_SAVE_DEBOUNCE_MS.
      expect(saved.value?.nodes[0]?.scheduleTrigger).toEqual({ type: 'cron', cron: '0 9 * * 1,2,3,4,5', timezone: 'Asia/Seoul', enabled: true, automation: true });
      expect(saved.value?.nodes[1]).toEqual(definition.nodes[1]);
    } finally {
      await act(async () => tree.unmount());
    }
  });
  test('seed 2 interval button saves a Seoul cron through the editor', async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const definition = { name: 'fixture', nodes: [{ id: 'clock', scheduleTrigger: { type: 'interval', interval: 3600000 } }] };
    const saved: { value?: WorkflowDefinitionLike } = {};
    let tree!: ReactTestRenderer;
    await act(async () => { tree = create(createElement(ScheduleTriggerEditor, { definition, nodeId: 'clock', onChange: next => { saved.value = next; } })); });
    try {
      const button = tree.root.findAllByType('button').find(item => item.children.includes('Use interval'))!;
      await act(async () => { button.props.onClick(); });
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 550)); }); // Source: ScheduleTriggerEditor AUTO_SAVE_DEBOUNCE_MS.
      expect(saved.value?.nodes[0]?.scheduleTrigger).toEqual({ type: 'cron', cron: '0 * * * *', timezone: 'Asia/Seoul', enabled: true, automation: true });
    } finally {
      await act(async () => tree.unmount());
    }
  });
  test('seed 1 previews selected weekdays and preserves unknown expressions', () => {
    expect(previewCron('30 9 * * 1,2,3,4,5')).toEqual({ text: 'Monday, Tuesday, Wednesday, Thursday, Friday at 09:30', matched: true });
    expect(previewCron('invalid')).toEqual({ text: 'Custom: invalid', matched: false });
  });
  test('seed 1 selected weekdays match the registry scheduler in Seoul, not on a weekend', () => {
    const cron = automationCron({ kind: 'daily', days: [1, 2, 3, 4, 5], time: '09:30' })!;
    expect(cronMatches(cron, new Date('2026-12-14T00:30:00Z'), { timeZone: 'Asia/Seoul' })).toBe(true);
    expect(cronMatches(cron, new Date('2026-12-13T00:30:00Z'), { timeZone: 'Asia/Seoul' })).toBe(false);
  });
  test('seed 2 interval matches the registry scheduler at the selected cadence', () => {
    const cron = automationCron({ kind: 'interval', minutes: quarterHour })!;
    expect(cronMatches(cron, new Date('2026-12-14T00:15:00Z'), { timeZone: 'Asia/Seoul' })).toBe(true);
    expect(cronMatches(cron, new Date('2026-12-14T00:16:00Z'), { timeZone: 'Asia/Seoul' })).toBe(false);
  });
  test('next runs respect Seoul weekdays and interval boundaries', () => {
    const now = new Date('2026-12-13T00:30:00Z');
    expect(automationNextRuns({ kind: 'daily', days: [1, 2, 3, 4, 5], time: '09:30' }, now, 2).map(d => d.toISOString())).toEqual(['2026-12-14T00:30:00.000Z', '2026-12-15T00:30:00.000Z']);
    expect(automationNextRuns({ kind: 'interval', minutes: quarterHour }, now, 2).map(d => d.toISOString())).toEqual(['2026-12-13T00:45:00.000Z', '2026-12-13T01:00:00.000Z']);
    expect(automationNextRuns({ kind: 'daily', days: [], time: '09:30' }, now, 2)).toEqual([]);
  });
  test('U1 Mon/Wed/Fri 09:00 becomes one Seoul cron', () => {
    expect(automationCron({ kind: 'daily', days: [5, 1, 3, 3], time: '09:00' })).toBe('0 9 * * 1,3,5');
    const plan = workflowGraphTriggerPlan({ name: 'fixture', description: 'fixture', nodes: [{ id: 'clock', scheduleTrigger: { type: 'cron', cron: '0 9 * * 1,3,5', timezone: 'Asia/Seoul' } }] });
    expect(plan.cron).toBe('0 9 * * 1,3,5');
    expect(plan.timeZone).toBe('Asia/Seoul');
  });
  test('a picker cron reads back into its selection; any other cron stays custom', () => {
    const selections = [
      { kind: 'daily' as const, days: [1, 3, 5], time: '09:00' },
      { kind: 'interval' as const, minutes: quarterHour },
      { kind: 'interval' as const, minutes: hourMinutes },
      { kind: 'interval' as const, minutes: threeHourMinutes },
    ];
    for (const selection of selections) expect(automationSelectionFromCron(automationCron(selection)!)).toEqual(selection);
    expect(automationSelectionFromCron('0 9 1 * *')).toBeNull();
    expect(automationSelectionFromCron('*/7 * * * *')).toBeNull();
  });
  test('monthly estimate: runs from the selection, cost only when the per-run cost is known', () => {
    const weekdays = automationMonthlyEstimate({ kind: 'daily', days: [1, 2, 3, 4, 5], time: '09:00' });
    expect(weekdays).toEqual({ runsPerMonth: 21.7, usd: null });
    expect(automationMonthlyEstimate({ kind: 'daily', days: [1, 2, 3, 4, 5], time: '09:00' }, 0.5)).toEqual({ runsPerMonth: 21.7, usd: 10.87 });
    expect(automationMonthlyEstimate({ kind: 'interval', minutes: hourMinutes }, 0)?.usd).toBe(0);
    expect(automationMonthlyEstimate({ kind: 'interval', minutes: nonDivisorMinutes }, 1)).toBeNull();
  });
  test('reopening a saved Automation shows its next runs and monthly line again', async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const definition = { name: 'fixture', nodes: [{ id: 'clock', scheduleTrigger: { type: 'cron', cron: '0 9 * * 1,3,5', timezone: 'Asia/Seoul', automation: true } }] };
    let tree!: ReactTestRenderer;
    await act(async () => { tree = create(createElement(ScheduleTriggerEditor, { definition, nodeId: 'clock', onChange: () => {}, costPerRunUsd: 0.5 })); });
    try {
      const text = JSON.stringify(tree.toJSON());
      expect(text).toContain('Next runs (Asia/Seoul)');
      expect(tree.root.findAllByType('li')).toHaveLength(3);
      expect(text).toContain('runs a month');
      expect(text).toContain('a month');
    } finally {
      await act(async () => tree.unmount());
    }
  });
  test('invalid inputs are rejected', () => {
    expect(automationCron({ kind: 'daily', days: [], time: '09:00' })).toBeNull();
    expect(automationCron({ kind: 'interval', minutes: nonDivisorMinutes })).toBeNull();
    expect(automationCron({ kind: 'daily', days: [1], time: '25:00' })).toBeNull();
  });
});
