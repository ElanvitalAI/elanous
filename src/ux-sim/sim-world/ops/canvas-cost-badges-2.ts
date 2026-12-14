import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { parse } from 'yaml';
import type { WorkflowRunEvent } from '../../../../apps/pwa/src/nexus/client.js';
import type { SimWorldScenario } from '../types.js';

interface PanelScreen {
  badges: string[];
  monthly: string[];
  alerts: string[];
}

interface PanelInput {
  baseUrl: string;
  workflowName: string;
  nodeId: string;
  events: readonly WorkflowRunEvent[];
  automationRunsPerMonth?: number;
}

interface Fixture extends PanelInput {
  expected: Record<'completed' | 'retry' | 'unscheduled', PanelScreen>;
}

export const canvasCostBadgesScenario: SimWorldScenario = {
  id: 'CANVAS-COST-BADGES-2',
  title: 'Verify rendered workflow run cost badges and the Automation monthly estimate',
  async run(ctx) {
    const { readNodeRunPanelScreen } = await import(new URL(
      '../../../../apps/pwa/src/test-devices/node-run-panel-screen.tsx',
      import.meta.url,
    ).href) as { readNodeRunPanelScreen: (input: PanelInput) => PanelScreen };
    const { fixture } = parse(readFileSync(new URL(
      '../../worlds/packs/ops/canvas-cost-badges-2.yaml',
      import.meta.url,
    ), 'utf8')) as { fixture: Fixture };
    const { events, expected, automationRunsPerMonth, ...panel } = fixture;
    const completed = events.slice(0, -1);
    const observed = {
      completed: readNodeRunPanelScreen({ ...panel, events: completed, automationRunsPerMonth }),
      retry: readNodeRunPanelScreen({ ...panel, events, automationRunsPerMonth }),
      unscheduled: readNodeRunPanelScreen({ ...panel, events: completed }),
    };
    ctx.recorder.event('pwa.node-run-cost-badges', observed);
    return isDeepStrictEqual(observed, expected)
      ? { ok: true }
      : { ok: false, diff: JSON.stringify({ observed, expected }) };
  },
};

export const simWorldScenarios = [canvasCostBadgesScenario];
