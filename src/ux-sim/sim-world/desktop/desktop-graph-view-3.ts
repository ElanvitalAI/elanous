import { startGraphTemplateFromDesktopAction } from '../../../self-implement/headless-elanous-driver.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-GRAPH-VIEW-3',
  title: 'The desktop action starts a graph template',
  async run(ctx) {
    const props = {
      cursor: 0,
      selectedNode: 2,
      nodes: [
        { id: 'implement' as const, label: 'implementation', status: 'done' as const },
        { id: 'review' as const, label: 'review', status: 'done' as const },
        { id: 'judgment' as const, label: 'judgment', status: 'blocked' as const, workerTerminal: 'pty:judgment-worker' },
        { id: 'landing' as const, label: 'landing', status: 'queued' as const },
      ],
      templates: [
        { id: 'implement-loop', title: 'Implement loop' },
        { id: 'research-loop', title: 'Research loop' },
      ],
    };

    const launched: string[] = [];
    const started = await startGraphTemplateFromDesktopAction({
      props,
      templateId: 'research-loop',
      startRun: (template) => {
        launched.push(template.id);
        return { runId: `sim-run-${ctx.seed}-${template.id}` };
      },
    });
    const missing = await startGraphTemplateFromDesktopAction({
      props,
      templateId: 'missing-template',
      startRun: (template) => {
        launched.push(template.id);
      },
    });

    ctx.recorder.event('desktop.graph-template-action', {
      synthetic: true,
      startedOk: started.ok,
      launched,
      missingReason: missing.ok ? null : missing.reason,
    });

    if (!started.ok) {
      return { ok: false, reason: 'desktop action failed to start graph template', diff: JSON.stringify(started) };
    }
    if (started.template.id !== 'research-loop' || started.runId !== `sim-run-${ctx.seed}-research-loop`) {
      return { ok: false, reason: 'unexpected template or runId', diff: JSON.stringify(started) };
    }
    if (!started.screen.includes('implement → review → judgment → landing')
      || !started.screen.includes('template started: Research loop (research-loop)')) {
      return { ok: false, reason: 'rendered screen omitted started template', diff: started.screen };
    }
    if (missing.ok || missing.reason !== 'template-not-found' || launched.join(',') !== 'research-loop') {
      return { ok: false, reason: 'missing template did not fail closed', diff: JSON.stringify({ missing, launched }) };
    }
    return { ok: true };
  },
}];
