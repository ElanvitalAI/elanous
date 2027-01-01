// CANVAS-WF-TO-V2 (Weave name · 대표 12-11 22:5x) — `workflow.brand` exists in en and ko, every locale falls back to en,
// and the /workflows screens draw the key's value instead of a spelled-out «Workflows».
import { afterAll, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { act, create } from 'react-test-renderer';
import { QueryClient } from '@tanstack/react-query';
import { NexusProvider } from '@/nexus/hooks/use-nexus-context';
import type { NexusClient } from '@/nexus/client';
import { WorkflowCreateModal } from './WorkflowCreateModal';
import { WORKFLOW_BRAND_STRINGS, workflowBrand, workflowBrandLocale, workflowText } from '../../../../../src/ui/workflow-brand';
import { WorkflowsPanel } from './WorkflowsPanel';
import { WorkflowPublishPanel } from './WorkflowPublishPanel';

test('workflow.brand = Weave (en) · 위브 (ko) · other locales fall back to en · same keys in both tables', () => {
  expect(WORKFLOW_BRAND_STRINGS.en['workflow.brand']).toBe('Weave');
  expect(WORKFLOW_BRAND_STRINGS.ko['workflow.brand']).toBe('위브');
  expect(Object.keys(WORKFLOW_BRAND_STRINGS.ko).sort()).toEqual(Object.keys(WORKFLOW_BRAND_STRINGS.en).sort());
  for (const [tag, want] of [['ko', 'ko'], ['ko-KR', 'ko'], ['en-US', 'en'], ['ja', 'en'], ['', 'en'], [undefined, 'en']] as const) {
    expect(workflowBrandLocale(tag)).toBe(want);
  }
  expect(workflowBrand('fr')).toBe('Weave');
  expect(workflowText('workflow.list', 'ko')).toBe('위브 목록');
  expect(workflowText('workflow.list', 'en')).toBe('Weave list');
  expect(workflowText('workflow.publish', 'en')).toBe('Publish Weave');
  for (const table of Object.values(WORKFLOW_BRAND_STRINGS)) {
    for (const value of Object.values(table)) expect(value).not.toMatch(/워크플로|Workflow/u);
  }
});

test('the /workflows screen and its publish panel draw the brand key, not «Workflows»', () => {
  const unconfigured = renderToStaticMarkup(<WorkflowsPanel />);
  expect(unconfigured).toContain(`>${workflowBrand('en')}</h2>`);
  expect(unconfigured).toContain(workflowText('workflow.unconfigured', 'en'));
  expect(unconfigured).not.toMatch(/Workflows|워크플로/u);
  const publish = renderToStaticMarkup(<WorkflowPublishPanel yaml={'nodes: []\n'} baseUrl="http://127.0.0.1:1" onClose={() => {}} />);
  expect(publish).toContain(`aria-label="${workflowText('workflow.publish')}"`);
});

const globals = globalThis as { window?: unknown; IS_REACT_ACT_ENVIRONMENT?: boolean };
const previousWindow = globals.window;
const previousAct = globals.IS_REACT_ACT_ENVIRONMENT;
afterAll(() => {
  if (previousWindow === undefined) delete globals.window; else globals.window = previousWindow;
  if (previousAct === undefined) delete globals.IS_REACT_ACT_ENVIRONMENT; else globals.IS_REACT_ACT_ENVIRONMENT = previousAct;
});

test('connected /workflows: the header says Weave and a new draft asks for the Weave name', async () => {
  globals.IS_REACT_ACT_ENVIRONMENT = true;
  globals.window = {
    matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
    localStorage: { getItem: () => null, setItem: () => {} },
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const client = {
    baseUrl: 'http://localhost:9999',
    workflowsEventsUrl: () => null,
    getWorkflows: async () => ({ workflows: [] }),
    getWorkflowRuns: async () => ({ runs: [] }),
    getPendingApprovals: async () => ({ pending: [] }),
  } as unknown as NexusClient;
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let renderer!: ReturnType<typeof create>;
  await act(async () => {
    renderer = create(<NexusProvider client={client} queryClient={queryClient}><WorkflowsPanel /></NexusProvider>);
  });
  const text = (node: { children: unknown[] }): string => node.children.map((c) => typeof c === 'string' ? c : text(c as { children: unknown[] })).join('');
  expect(text(renderer.root.findByType('h1'))).toBe('Weave');
  await act(async () => { renderer.root.findAllByType('button').find((b) => b.children.includes('+ New'))!.props.onClick(); });
  await act(async () => { renderer.root.findByType(WorkflowCreateModal).props.onApply('name: weekly\nnodes: []\n', 'weekly'); });
  const labels = renderer.root.findAllByType('label').map(text);
  expect(labels).toContain(workflowText('workflow.nameField', 'en'));
  expect(labels.join(' ')).toContain('Weave name');
  await act(async () => { renderer.unmount(); });
  queryClient.clear();
});
