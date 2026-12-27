import { createRequire } from 'node:module';
import type { SimWorldScenario } from '../types';
import type { OfficeDataSource, OfficeDevice, OfficeJob } from '../../../../apps/pwa/src/lib/office-data';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
interface TestNode {
  type: unknown;
  props: { [key: string]: unknown; onClick(): void; onChange(event: { target: { value: string } }): void; onSubmit(event: { preventDefault(): void }): void };
  findAll(predicate: (node: TestNode) => boolean): TestNode[];
  findAllByProps(props: Record<string, unknown>): TestNode[];
  findByProps(props: Record<string, unknown>): TestNode;
  findByType(type: string): TestNode;
}
interface TestTree { root: TestNode; toJSON(): unknown; unmount(): void }
const { createElement } = requirePwa('react') as { createElement(component: unknown, props: unknown): unknown };
const { create, act } = requirePwa('react-test-renderer') as { create(element: unknown): TestTree; act(callback: () => Promise<void>): Promise<void> };
const entryPath = '../../../../apps/pwa/src/components/views/OfficeDesktopEntry.tsx';
const { OfficeDesktopEntry } = await import(entryPath);

export const simWorldScenarios: readonly SimWorldScenario[] = [
  ['GOAL-OFFICE-VIEW-DESKTOP-SURFACE-PROOF', 'Four ledger devices and a sentence create one office job'],
  ['OFFICE-VIEW-EMPTY-LEDGER', 'L2: empty device ledger offers onboarding'],
  ['OFFICE-VIEW-NEEDS-HUMAN', 'L2: secure desktop needs-human links to its decision card'],
].map(([id, title]) => ({
  id: id!, title: title!,
  async run(ctx) {
    const empty = id === 'OFFICE-VIEW-EMPTY-LEDGER';
    const human = id === 'OFFICE-VIEW-NEEDS-HUMAN';
    const devices: OfficeDevice[] = empty ? [] : Array.from({ length: 4 }, (_, index) => ({
      id: `synthetic-device-${ctx.seed}-${index}`, health: 'healthy', readiness: human && index === 0 ? 'needs-human' : 'ready',
      currentJob: index === 1 ? 'synthetic-running-job' : null,
      ...(human && index === 0 ? { decisionId: 'synthetic-decision' } : {}),
    }));
    const jobs: OfficeJob[] = [{ id: 'synthetic-recent-job', state: 'done' }];
    const submissions: string[] = [];
    const source: OfficeDataSource = {
      read: async () => ({ devices, jobs: [...jobs], jobsAvailable: true }),
      start: async sentence => {
        submissions.push(sentence);
        const job = { id: 'synthetic-new-job', state: 'queued' };
        jobs.unshift(job); return job;
      },
    };
    let tree: ReturnType<typeof create> | undefined;
    try {
      await act(async () => { tree = create(createElement(OfficeDesktopEntry, { source })); });
      await act(async () => { tree!.root.findByProps({ 'aria-expanded': false }).props.onClick(); });
      const root = tree!.root;
      const rows = root.findAll(node => node.type === 'tr' && node.props['data-office-device'] !== undefined);
      let ok = rows.length === devices.length && root.findAllByProps({ 'data-view-kind': 'office' }).length === 1;
      if (empty) ok &&= root.findAllByProps({ 'data-office-empty': '' }).length === 1 && JSON.stringify(tree!.toJSON()).includes('Add PCs');
      else if (human) ok &&= root.findAllByProps({ 'data-office-readiness': 'needs-human' }).length === 1 && root.findAllByProps({ href: '/home#decision-synthetic-decision' }).length === 1;
      else {
        ok &&= JSON.stringify(tree!.toJSON()).includes('synthetic-running-job') && root.findAllByProps({ 'data-office-job': 'synthetic-recent-job' }).length === 1;
        await act(async () => { root.findByType('textarea').props.onChange({ target: { value: 'Check office readiness' } }); });
        await act(async () => {
          const submit = root.findByType('form').props.onSubmit;
          submit({ preventDefault() {} }); submit({ preventDefault() {} });
        });
        ok &&= submissions.length === 1 && submissions[0] === 'Check office readiness' && root.findAllByProps({ 'data-office-job': 'synthetic-new-job' }).length === 1;
      }
      ctx.recorder.event('desktop.office', { rows: rows.length, submissions: submissions.length, empty, human, ok });
      return ok ? { ok: true } : { ok: false, reason: 'office desktop entry mismatch', diff: JSON.stringify({ rows: rows.length, submissions, empty, human }) };
    } catch (error) {
      return { ok: false, reason: 'office desktop entry mismatch', diff: String(error) };
    } finally { if (tree) await act(async () => { tree!.unmount(); }); }
  },
}));
