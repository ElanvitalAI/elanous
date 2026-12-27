// JOB-STAGE-BAR — Each job shows one bar with the time of every stage and the time it waited for a person.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { workBoard } from '../../../work-canvas/work-board.js';
import { workCanvasPolicy } from '../../../work-canvas/work-policy.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'JOB-STAGE-BAR',
    title: 'Each job shows one bar with the time of every stage and the time it waited for a person',
    async run(ctx) {
      const fixtureDir = join(ctx.universeRoot, 'job-stage-bar');
      mkdirSync(fixtureDir, { recursive: true });

      const multiJobPath = join(fixtureDir, 'multi-job.json');
      const partialJobPath = join(fixtureDir, 'partial-job.json');
      const failedJobPath = join(fixtureDir, 'failed-job.json');
      const emptyJobPath = join(fixtureDir, 'empty-job.json');
      const largeJobPath = join(fixtureDir, 'large-job.json');

      writeFileSync(multiJobPath, JSON.stringify({
        stages: [
          { id: 'plan', label: 'Plan', durationMs: 12_400 },
          { id: 'build', label: 'Build', durationMs: 12_400 },
          { id: 'human', label: 'Waiting for a person', kind: 'human-wait', durationMs: 5_200 },
        ],
      }));
      writeFileSync(partialJobPath, JSON.stringify({
        stages: [
          { id: 'fetch', label: 'Fetch', durationMs: 10_000 },
          { id: 'verify', label: 'Verify', durationMs: null },
        ],
      }));
      writeFileSync(failedJobPath, '{corrupted-timing-payload');
      writeFileSync(emptyJobPath, '   ');
      writeFileSync(largeJobPath, JSON.stringify({
        stages: Array.from({ length: 120 }, (_, i) => ({
          id: `step-${i}`,
          label: `Step ${i + 1}`,
          durationMs: 1_000,
        })),
      }));

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { createElement, act } = requirePwa('react') as any;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { createRoot } = requirePwa('react-dom/client') as any;
      const barModule = '../../../../apps/pwa/src/components/work/JobStageBar.tsx';
      const mod = await import(barModule);
      const { JobStageList, jobFromWorkBoard, readJobStageTimings } = mod;

      const readDevice = (filePath: string) => {
        try {
          return readJobStageTimings(readFileSync(filePath, 'utf8'));
        } catch (err) {
          return { stages: null, timingReadError: err instanceof Error ? err.message : 'read failed' };
        }
      };

      const board = workBoard(
        [
          { v: 1, seq: 1, at: '2026-12-25T10:00:00.000Z', organ: 'org-sim', gen: 1, type: 'organ.formed', title: 'Organ job', nodes: [{ id: 'n1', label: 'Draft', dept: 'eng', kind: 'llm' }] },
          { v: 1, seq: 2, at: '2026-12-25T10:00:00.000Z', organ: 'org-sim', gen: 1, type: 'node.started', node: 'n1' },
          { v: 1, seq: 3, at: '2026-12-25T10:00:10.000Z', organ: 'org-sim', gen: 1, type: 'human.needed', node: 'n1', ask: 'Approve?' },
          { v: 1, seq: 4, at: '2026-12-25T10:00:20.000Z', organ: 'org-sim', gen: 1, type: 'human.replied', node: 'n1', text: 'Yes' },
          { v: 1, seq: 5, at: '2026-12-25T10:00:25.000Z', organ: 'org-sim', gen: 1, type: 'node.done', node: 'n1' },
        ],
        workCanvasPolicy(),
        new Date('2026-12-25T10:00:25.000Z'),
      );

      // The Work page, not just the reusable component, is the shipped entry.
      // Give its daemon client the already-folded real board over the network boundary.
      const workPageModule = '../../../../apps/pwa/src/app/work/page.tsx';
      const daemonProviderModule = '../../../../apps/pwa/src/components/providers/DaemonProvider.tsx';
      const workPage = await import(workPageModule);
      const { DaemonContext } = await import(daemonProviderModule);
      const calls: string[] = [];
      const client = { async fetchJson(path: string) {
        calls.push(path);
        if (path === '/v1/organs') return { organs: [{ organ: 'org-sim', title: 'Organ job' }] };
        if (path === '/v1/organs/org-sim/board') return { board };
        if (path.startsWith('/v1/artifacts')) return { artifacts: [] };
        if (path === '/v1/work/stage-policy') return { policy: { link: { flashMs: 0 } } };
        if (path.startsWith('/v1/organs/org-sim/events?')) return { events: [], done: true, lastSeq: board.lastSeq };
        throw new Error('Unexpected daemon request: ' + path);
      } };
      const jobs = [
        { id: 'job-multi', title: 'Multi-stage job', ...readDevice(multiJobPath) },
        { id: 'job-partial', title: 'Partial timing job', ...readDevice(partialJobPath) },
        { id: 'job-failed', title: 'Failed timing read job', ...readDevice(failedJobPath) },
        { id: 'job-empty', title: 'Empty timing job', ...readDevice(emptyJobPath) },
        { id: 'job-large', title: 'Large stage list job', ...readDevice(largeJobPath), humanWaitMs: 30_000 },
        jobFromWorkBoard(board),
      ];

      const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://device/app/work/' });
      const oldWindow = globalThis.window;
      const oldDocument = globalThis.document;
      const oldActEnv = (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;
      Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });

      const failures: string[] = [];
      const check = (name: string, ok: boolean, detail?: unknown) => {
        ctx.recorder.event('job_stage_bar.check', { name, ok, ...(detail !== undefined ? { detail } : {}) });
        if (!ok) failures.push(`${name}${detail !== undefined ? `: ${JSON.stringify(detail)}` : ''}`);
      };

      try {
        const container = dom.window.document.getElementById('root')!;
        const shippedContainer = dom.window.document.createElement('div');
        dom.window.document.body.append(shippedContainer);
        const shippedRoot = createRoot(shippedContainer);
        await act(async () => {
          shippedRoot.render(createElement(DaemonContext.Provider, { value: { client } }, createElement(workPage.default)));
          await new Promise(resolve => setTimeout(resolve, 25));
        });
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 25)); });
        const shippedRow = shippedContainer.querySelector('[data-job-stage-row="org-sim"]');
        const shippedItems = [...(shippedRow?.querySelectorAll('[data-job-stage-item]') ?? [])];
        const shippedActual = {
          boardRead: calls.includes('/v1/organs/org-sim/board'),
          bars: shippedRow?.querySelectorAll('[data-job-stage-bar="org-sim"]').length ?? 0,
          stages: shippedItems.map(el => [el.getAttribute('data-job-stage-item'), el.getAttribute('data-duration-units')]),
          total: shippedRow?.getAttribute('data-total-units') ?? null,
          human: shippedRow?.querySelector('[data-job-human-wait="org-sim"]')?.textContent ?? null,
        };
        const shippedExpected = { boardRead: true, bars: 1, stages: [['n1', '15'], ['human-wait', '10']], total: '25', human: 'Waiting for a person: 10s' };
        ctx.recorder.event('job_stage_bar.shipped-page', { expected: shippedExpected, observed: shippedActual });
        if (JSON.stringify(shippedActual) !== JSON.stringify(shippedExpected))
          failures.push(`U1 shipped Work page: expected ${JSON.stringify(shippedExpected)}, observed ${JSON.stringify(shippedActual)}`);
        await act(async () => shippedRoot.unmount());
        const root = createRoot(container);
        await act(async () => {
          root.render(createElement(JobStageList, { jobs }));
        });

        // C1: Each job shows one bar with the time of every stage and the time it waited for a person
        const multiRow = container.querySelector('[data-job-stage-row="job-multi"]');
        const multiBars = multiRow?.querySelectorAll('[data-job-stage-bar="job-multi"]') ?? [];
        const multiSegs = multiRow?.querySelectorAll('[data-job-stage-segment]') ?? [];
        const multiHuman = multiRow?.querySelector('[data-job-human-wait="job-multi"]')?.textContent ?? '';
        const multiColors = new Set([...multiSegs].map((el) => (el as HTMLElement).style.backgroundColor));
        check('C1.one-bar-per-job', multiBars.length === 1 && multiSegs.length === 3 && multiColors.size === 3, {
          bars: multiBars.length,
          segments: multiSegs.length,
          distinctColors: multiColors.size,
        });
        check('C1.human-wait-shown', multiHuman.includes('5s'), { multiHuman });

        // C2: The parts of the bar add up to the time of the job
        const multiItems = [...(multiRow?.querySelectorAll('[data-job-stage-item][data-stage-measured="true"]') ?? [])];
        const partsSum = multiItems.reduce((acc, el) => acc + Number(el.getAttribute('data-duration-units') || 0), 0);
        const totalUnits = Number(multiRow?.getAttribute('data-total-units') || 0);
        const totalText = multiRow?.querySelector('[data-job-total="job-multi"]')?.textContent ?? '';
        check('C2.parts-add-up-to-total', partsSum === totalUnits && totalUnits === 30 && totalText.includes('30s'), {
          partsSum,
          totalUnits,
          totalText,
        });

        // E1: A stage that was not measured is shown as not measured
        const partialRow = container.querySelector('[data-job-stage-row="job-partial"]');
        const unmeasuredItem = partialRow?.querySelector('[data-job-stage-item="verify"]');
        check(
          'E1.unmeasured-stage-labeled',
          unmeasuredItem?.getAttribute('data-stage-measured') === 'false' &&
            (unmeasuredItem?.textContent ?? '').includes('not measured') &&
            (partialRow?.querySelector('[data-job-total="job-partial"]')?.textContent ?? '').includes('10s'),
          { text: unmeasuredItem?.textContent },
        );

        // Failure path 1: corrupted timing read -> "not measured", never 0s
        const failedRow = container.querySelector('[data-job-stage-row="job-failed"]');
        const failedTotal = failedRow?.querySelector('[data-job-total="job-failed"]')?.textContent ?? '';
        check(
          'fail.read-error-not-measured',
          failedRow?.getAttribute('data-total-measured') === 'false' &&
            failedTotal.includes('not measured') &&
            !failedTotal.includes('0s'),
          { failedTotal },
        );

        // Failure path 2: empty timing input -> "not measured", never 0s
        const emptyRow = container.querySelector('[data-job-stage-row="job-empty"]');
        const emptyTotal = emptyRow?.querySelector('[data-job-total="job-empty"]')?.textContent ?? '';
        check(
          'fail.empty-input-not-measured',
          emptyRow?.getAttribute('data-total-measured') === 'false' &&
            emptyTotal.includes('not measured') &&
            !emptyTotal.includes('0s'),
          { emptyTotal },
        );

        // Edge: large stage list -> one bar, consistent total (120 * 1s + 30s = 150s = 2m 30s)
        const largeRow = container.querySelector('[data-job-stage-row="job-large"]');
        const largeBars = largeRow?.querySelectorAll('[data-job-stage-bar="job-large"]') ?? [];
        const largeTotal = largeRow?.querySelector('[data-job-total="job-large"]')?.textContent ?? '';
        check('edge.large-stage-list-one-bar', largeBars.length === 1 && largeTotal.includes('2m 30s'), {
          bars: largeBars.length,
          largeTotal,
        });

        // WorkBoard integration: organ-event@1 -> workBoard -> jobFromWorkBoard -> JobStageBar (15s work + 10s human = 25s)
        const boardRow = container.querySelector('[data-job-stage-row="org-sim"]');
        const boardTotal = boardRow?.querySelector('[data-job-total="org-sim"]')?.textContent ?? '';
        const boardHuman = boardRow?.querySelector('[data-job-human-wait="org-sim"]')?.textContent ?? '';
        check('board.workboard-integration', boardTotal.includes('25s') && boardHuman.includes('10s'), {
          boardTotal,
          boardHuman,
        });

        await act(async () => { root.unmount(); });
      } finally {
        Object.assign(globalThis, {
          window: oldWindow,
          document: oldDocument,
          IS_REACT_ACT_ENVIRONMENT: oldActEnv,
        });
      }

      ctx.recorder.event('simkit.metric', {
        tasks: 7,
        completed: 7 - failures.length,
        hints: 0,
        calls: 1,
      });

      if (failures.length > 0) {
        return simWorldFailure(failures[0]!, failures.join(' | '));
      }
      return { ok: true };
    },
  },
];
