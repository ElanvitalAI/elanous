// DESKTOP-GRAPH-ELAN-MARKET slice: preview a bundled template and edit a local copy.
// The memory inputs and desktop actions are synthetic.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { classifyResidentSample, parseDesktopMemBudgetPolicy } from '../../../../apps/desktop/src/memory-budget.js';
import { handleGraphsClone, handleGraphsGet, handleGraphsPut } from '../../../nexus/api/graphs-api.js';
import { defaultGraphsDir } from '../../../self-implement/graph-templates.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-GRAPH-TEMPLATE-PREVIEW',
  title: 'Preview and edit a graph template on a simulated single 16 GB desktop',
  async run(ctx) {
    const policy = parseDesktopMemBudgetPolicy(readFileSync('graphs/policies/desktop-mem-budget.yaml', 'utf8'));
    const memory = classifyResidentSample({ electronShellMb: 250, elsMb: 20, elnMb: 150, measuredAt: '2026-12-03T00:00:00Z' }, policy);
    ctx.recorder.event('desktop-memory', { machines: 1, capacityGb: 16, synthetic: true, memory });
    if (!memory.ok) return { ok: false, reason: 'synthetic memory exceeds desktop policy', diff: JSON.stringify(memory) };

    const coreDir = defaultGraphsDir();
    const deps = { coreDir, mineDir: join(ctx.universeRoot, 'graphs') };
    const previewPath = '/v1/graphs/research-loop/yaml';
    const preview = await handleGraphsGet(previewPath, coreDir, deps);
    const template = await preview.json() as { source?: string; editable?: boolean; yaml?: string };
    ctx.recorder.event('template-preview', { status: preview.status, source: template.source, editable: template.editable });
    if (!preview.ok || template.source !== 'core' || template.editable !== false || !template.yaml) {
      return { ok: false, reason: 'template preview is unavailable', diff: `expected a read-only core YAML response, got ${preview.status}` };
    }

    const request = (path: string, method: 'POST' | 'PUT', body: object) => new Request(new URL(path, 'http://localhost'), {
      method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    const newId = 'desktop-template-copy';
    const clonePath = '/v1/graphs/research-loop/clone';
    const clone = await handleGraphsClone(clonePath, request(clonePath, 'POST', { newId }), deps);
    const copyPath = `/v1/graphs/${newId}/yaml`;
    const copy = await handleGraphsGet(copyPath, coreDir, deps);
    const draft = await copy.json() as { source?: string; editable?: boolean; yaml?: string };
    ctx.recorder.event('template-copy', { status: clone.status, source: draft.source, editable: draft.editable });
    if (clone.status !== 201 || !copy.ok || draft.source !== 'mine' || draft.editable !== true || !draft.yaml) {
      return { ok: false, reason: 'template copy is unavailable', diff: `clone returned ${clone.status}, copy returned ${copy.status}` };
    }

    const yaml = draft.yaml.replace('max_visits: 7', 'max_visits: 8');
    const saved = await handleGraphsPut(copyPath, request(copyPath, 'PUT', { yaml }), deps);
    const savedCopy = await handleGraphsGet(copyPath, coreDir, deps);
    const savedTemplate = await handleGraphsGet(previewPath, coreDir, deps);
    const copyUpdated = yaml !== draft.yaml && (await savedCopy.json()).yaml === yaml;
    const templatePreserved = (await savedTemplate.json()).yaml === template.yaml;
    ctx.recorder.event('template-edit', { status: saved.status, copyUpdated, templatePreserved });
    if (!saved.ok || !copyUpdated || !templatePreserved) {
      return { ok: false, reason: 'editing the copy did not preserve the template', diff: JSON.stringify({ status: saved.status, copyUpdated, templatePreserved }) };
    }
    return { ok: true };
  },
}];
