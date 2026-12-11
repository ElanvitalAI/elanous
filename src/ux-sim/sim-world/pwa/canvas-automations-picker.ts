import { stringify } from 'yaml';
import { automationCron, writePayload } from '../../../../apps/pwa/src/components/workflows/triggers/automations-picker.js';
import { handleWorkflowPut } from '../../../nexus/api/workflows.js';
import { handleTriggersSnapshot, type TriggerSnapshot } from '../../../nexus/api/triggers.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CANVAS-AUTOMATIONS-PICKER',
  title: 'An automation selected on a workflow is saved to the trigger registry',
  async run(ctx) {
    const previousCwd = process.cwd();
    try {
      process.chdir(ctx.universeRoot);
      const fixtures = [
        { selection: { kind: 'daily' as const, days: [1, 2, 3, 4, 5], time: '09:30' }, expected: '30 9 * * 1,2,3,4,5' },
        { selection: { kind: 'interval' as const, minutes: 15 }, expected: '*/15 * * * *' },
        { selection: { kind: 'daily' as const, days: [0, 6], time: '18:05' }, expected: '5 18 * * 0,6' },
        { selection: { kind: 'daily' as const, days: [1, 3, 5], time: '09:00' }, expected: '0 9 * * 1,3,5' },
      ]; // Source: CANVAS-AUTOMATIONS-PICKER proof_budget seeds, cron test fixtures and contract U1 (Mon/Wed/Fri 09:00).
      const fixture = fixtures[(ctx.seed - 1) % fixtures.length]!;
      const cron = automationCron(fixture.selection);
      if (!cron) return { ok: false, reason: 'picker', diff: 'selection was rejected' };
      const workflow = writePayload({ name: 'sim-automation', description: 'Synthetic scheduled workflow', nodes: [{ id: 'clock', scheduleTrigger: { type: 'interval', interval: 3600000 } }] },
        'clock', { type: 'cron', cron, timezone: 'Asia/Seoul', automation: true });
      const request = new Request('about:blank', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ yaml: stringify(workflow) }) });
      const response = await handleWorkflowPut(request, 'sim-automation', { noAuth: true });
      const body = await response.text();
      // The workflow trigger registry (GET /v1/triggers) is read from the saved YAML — the same discovery the scheduler uses.
      const snapshotResponse = await handleTriggersSnapshot(new Request('about:blank'), { noAuth: true });
      const snapshot = await snapshotResponse.json() as TriggerSnapshot;
      const rows = snapshot.triggers.filter(row => row.workflowName === 'sim-automation' && row.variant === 'schedule');
      const match = rows.filter(row => row.payload['cron'] === fixture.expected && row.payload['timezone'] === 'Asia/Seoul' && row.payload['automation'] === true);
      ctx.recorder.event('pwa.canvas-automations-picker', { status: response.status, registryStatus: snapshotResponse.status, scheduleRows: rows.length, matchingRows: match.length });
      return response.ok && snapshotResponse.ok && rows.length === 1 && match.length === 1 ? { ok: true } : { ok: false, reason: 'registry-row', diff: `save status ${response.status}, registry ${snapshotResponse.status}, schedule rows ${rows.length}, matching rows ${match.length}; ${body}` };
    } finally {
      process.chdir(previousCwd);
    }
  },
}];
