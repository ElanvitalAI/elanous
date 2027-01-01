import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setElanousConfigDir, resetElanousConfigDir } from '../elanous-config-dir.js';
import { addItem, listChecklist } from './checklist.js';
import {
  buildLiveDebtChecklistInput,
  ensureLiveDebt,
  formatSimForwardMixVector,
  liveDebtCellId,
  rejudgeSimForwardHoleLive,
  runSimForwardHoleChain,
  validateSimForwardHoleSpec,
  type SimForwardChecklistPort,
} from './sim-forward-hole.js';
import type { Checklist, ChecklistAddInput, ChecklistItem } from './checklist.js';
import { provenanceEvidenceLine } from '../provenance/provenance.js';

function createInMemoryChecklistPort(version: string, seedItems: readonly ChecklistItem[] = []): SimForwardChecklistPort {
  const items = new Map<string, ChecklistItem>(seedItems.map((item) => [item.id, { ...item }]));
  return {
    list: (v): Checklist => ({
      version: v,
      released: '0.4.11',
      dev: v,
      items: [...items.values()],
      history: [],
    }),
    addItem: (v, input: ChecklistAddInput): Checklist => {
      if (items.has(input.id)) throw new Error(`duplicate cell: ${input.id}`);
      const item: ChecklistItem = {
        id: input.id,
        title: input.title,
        status: 'yellow',
        ...(input.owner ? { owner: input.owner } : {}),
        ...(input.priority ? { priority: input.priority } : {}),
        ...(input.predecessors ? { predecessors: input.predecessors } : {}),
        ...(input.refs ? { refs: input.refs } : {}),
        ...(input.body ? { body: input.body } : {}),
        ...(input.doneCriterion ? { doneCriterion: input.doneCriterion } : {}),
        ...(input.source ? { source: input.source } : {}),
        updatedAt: '2026-12-02T00:00:00.000Z',
        updatedBy: 'test',
      };
      items.set(item.id, item);
      return { version: v, released: '0.4.11', dev: v, items: [...items.values()], history: [] };
    },
    setItem: (v, id, patch, by): Checklist => {
      const existing = items.get(id);
      if (!existing) throw new Error(`missing cell: ${id}`);
      const provSuffix = patch.provenance ? `\n${provenanceEvidenceLine(patch.provenance)}` : '';
      const updated: ChecklistItem = {
        ...existing,
        ...(patch.status ? { status: patch.status } : {}),
        ...(patch.evidence !== undefined ? { evidence: `${patch.evidence}${provSuffix}` } : {}),
        updatedAt: '2026-12-02T00:00:01.000Z',
        updatedBy: by,
      };
      items.set(id, updated);
      return { version: v, released: '0.4.11', dev: v, items: [...items.values()], history: [] };
    },
  };
}

describe('SIM-FORWARD-HOLE (RFC-hybrid-sim-real §4 H6)', () => {
  test('validates I1 device provenance and I3 prod lease fail-closed', () => {
    const missingDevice = validateSimForwardHoleSpec({
      cellId: 'IOS-WDA-SMOKE',
      version: '0.4.12',
      boundary: 'device',
      missingReason: 'physical iPhone offline',
      device: '',
      universe: 'sim',
    });
    expect(missingDevice.ok).toBe(false);

    const missingProdLease = validateSimForwardHoleSpec({
      cellId: 'IOS-WDA-SMOKE',
      version: '0.4.12',
      boundary: 'device',
      missingReason: 'physical iPhone offline',
      device: 'fake-iphone-wda',
      universe: 'prod',
    });
    expect(missingProdLease.ok).toBe(false);
    if (!missingProdLease.ok) {
      expect(missingProdLease.errors.some((e) => e.includes('lease (I3)'))).toBe(true);
    }

    const leasedProd = validateSimForwardHoleSpec({
      cellId: 'IOS-WDA-SMOKE',
      version: '0.4.12',
      boundary: 'device',
      missingReason: 'physical iPhone offline',
      device: 'fake-iphone-wda',
      universe: 'prod',
      lease: 'lease-h6-1202',
    });
    expect(leasedProd.ok).toBe(true);
    expect(liveDebtCellId('IOS-WDA-SMOKE')).toBe('IOS-WDA-SMOKE-LIVE');
    expect(liveDebtCellId('IOS-WDA-SMOKE-LIVE')).toBe('IOS-WDA-SMOKE-LIVE');
  });

  test('fills missing real hole, executes downstream chain, blocks real outbound leaks (I2), and auto-creates -LIVE debt (I4)', async () => {
    const port = createInMemoryChecklistPort('0.4.12', [
      {
        id: 'IOS-WDA-SMOKE',
        title: 'iPhone real device smoke check',
        status: 'yellow',
        updatedAt: '2026-12-02T00:00:00.000Z',
        updatedBy: 'OP',
      },
    ]);

    const realSinkCalls: string[] = [];
    const executedSteps: string[] = [];

    const result = await runSimForwardHoleChain({
      hole: {
        cellId: 'IOS-WDA-SMOKE',
        version: '0.4.12',
        boundary: 'device',
        missingReason: 'no physical iPhone attached',
        device: 'fake-iphone-wda',
        scenario: 'release-chain-h6',
        universe: 'test',
        clock: 'sim',
      },
      checklist: port,
      steps: [
        {
          id: 'device-check',
          kind: 'hole',
          boundary: 'device',
          run: () => {
            executedSteps.push('device-check');
            return { ok: true, summary: 'fake-iphone-wda passed smoke' };
          },
        },
        {
          id: 'staging-deploy',
          kind: 'downstream',
          boundary: 'deploy',
          run: ({ provenance }) => {
            executedSteps.push('staging-deploy');
            // Even if a downstream step claims prod/real, I2 inheritance must keep it sim-tainted.
            expect(provenance.source).toBe('sim');
            return {
              ok: true,
              summary: 'deploy artifact verified in test universe',
              provenance: { universe: 'prod', source: 'real' },
            };
          },
        },
        {
          id: 'release-notify',
          kind: 'outbound-side-effect',
          boundary: 'notify',
          run: () => {
            executedSteps.push('release-notify');
            return {
              ok: true,
              summary: 'attempted release notification',
              outboundAction: { kind: 'external-notify', id: 'notify-0.4.12' },
            };
          },
          outboundSink: (action) => {
            realSinkCalls.push(action.id);
          },
        },
      ],
    });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('expected ok');

    // Entire chain executed past the hole to catch downstream issues.
    expect(executedSteps).toEqual(['device-check', 'staging-deploy', 'release-notify']);
    // I2: sim-tainted provenance never promoted to real, and real outbound sink never fired.
    expect(result.finalProvenance.source).toBe('sim');
    expect(realSinkCalls).toEqual([]);
    expect(result.outboundObservations).toHaveLength(1);
    expect(result.outboundObservations[0]?.type).toBe('sim.leak-blocked');
    // I4: grade is honest (never green(real)), mix vector & provenance line recorded.
    expect(result.grade).toBe('green(hybrid)');
    expect(result.mixVector).toBe(
      formatSimForwardMixVector([
        { boundary: 'device', mode: 'sim(fake-iphone-wda)' },
        { boundary: 'deploy', mode: 'sim' },
        { boundary: 'notify', mode: 'blocked(I2)' },
      ]),
    );
    expect(result.provenanceLine).toContain('provenance: test/sim · device=fake-iphone-wda');

    // Automatic -LIVE debt cell created with predecessor + source evidence recorded.
    expect(result.liveDebt.id).toBe('IOS-WDA-SMOKE-LIVE');
    expect(result.liveDebt.status).toBe('created');
    const board = port.list('0.4.12');
    const debtItem = board.items.find((item) => item.id === 'IOS-WDA-SMOKE-LIVE');
    expect(debtItem).toBeDefined();
    expect(debtItem?.predecessors).toEqual(['IOS-WDA-SMOKE']);
    expect(debtItem?.body).toContain('fake-iphone-wda');
    const sourceItem = board.items.find((item) => item.id === 'IOS-WDA-SMOKE');
    expect(sourceItem?.evidence).toContain('debt=IOS-WDA-SMOKE-LIVE');
    expect(sourceItem?.evidence).toContain('provenance: test/sim · device=fake-iphone-wda');

    // Re-running the same sim-forward hole is idempotent on the -LIVE debt cell.
    const secondRun = await runSimForwardHoleChain({
      hole: {
        cellId: 'IOS-WDA-SMOKE',
        version: '0.4.12',
        boundary: 'device',
        missingReason: 'still offline',
        device: 'fake-iphone-wda',
        universe: 'test',
      },
      checklist: port,
      steps: [
        {
          id: 'device-check',
          kind: 'hole',
          run: () => ({ ok: true, summary: 'passed again' }),
        },
      ],
    });
    expect(secondRun.ok).toBe(true);
    if (secondRun.ok) {
      expect(secondRun.liveDebt.status).toBe('already-exists');
      expect(secondRun.grade).toBe('green(sim)');
    }
  });

  test('downstream failure yields yellow grade while still recording -LIVE debt', async () => {
    const port = createInMemoryChecklistPort('0.4.12');
    const result = await runSimForwardHoleChain({
      hole: {
        cellId: 'APPROVAL-GATE',
        version: '0.4.12',
        boundary: 'external-approval',
        missingReason: 'partner unavailable',
        device: 'fake-approval-stub',
        universe: 'sim',
      },
      checklist: port,
      steps: [
        { id: 'hole-approval', kind: 'hole', run: () => ({ ok: true, summary: 'stub approved' }) },
        { id: 'downstream-pack', kind: 'downstream', run: () => ({ ok: false, summary: 'packaging checksum mismatch' }) },
      ],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('expected ok');
    expect(result.grade).toBe('yellow');
    expect(result.liveDebt.id).toBe('APPROVAL-GATE-LIVE');
  });

  test('rejudgeSimForwardHoleLive resolves ONLY the -LIVE debt cell and rejects non-real provenance', () => {
    const spec = {
      cellId: 'IOS-WDA-SMOKE',
      version: '0.4.12',
      boundary: 'device',
      missingReason: 'offline',
      device: 'fake-iphone-wda',
      universe: 'test' as const,
    };
    const validated = validateSimForwardHoleSpec(spec);
    if (!validated.ok) throw new Error('expected valid');
    const debtInput = buildLiveDebtChecklistInput(spec, validated.provenance, 'mix: device=sim(fake-iphone-wda)');
    const port = createInMemoryChecklistPort('0.4.12');
    port.addItem('0.4.12', debtInput);

    // Rejects sim provenance fail-closed.
    const rejected = rejudgeSimForwardHoleLive({
      version: '0.4.12',
      cellId: 'IOS-WDA-SMOKE',
      boundary: 'device',
      realProvenance: { universe: 'test', source: 'sim', device: 'fake-iphone-wda' },
      evidence: 'fake recheck',
      checklist: port,
    });
    expect(rejected.ok).toBe(false);

    // Accepts genuine real provenance and updates ONLY the -LIVE debt cell.
    const accepted = rejudgeSimForwardHoleLive({
      version: '0.4.12',
      cellId: 'IOS-WDA-SMOKE',
      boundary: 'device',
      realProvenance: { universe: 'prod', source: 'real', device: 'iphone-16-duo', clock: 'real' },
      evidence: 'WDA smoke passed on physical iPhone 16 Duo',
      checklist: port,
    });
    expect(accepted.ok).toBe(true);
    if (!accepted.ok) throw new Error('expected accepted');
    expect(accepted.liveDebtCellId).toBe('IOS-WDA-SMOKE-LIVE');
    expect(accepted.updatedChecklist).toBe(true);
    expect(accepted.eligibleForGreen).toBe(true);
    const debtItem = port.list('0.4.12').items.find((item) => item.id === 'IOS-WDA-SMOKE-LIVE');
    expect(debtItem?.evidence).toContain('WDA smoke passed on physical iPhone 16 Duo');
    expect(debtItem?.evidence).toContain('provenance: prod/real · device=iphone-16-duo · clock=real');
  });
});

test('live debt is registered once through the checklist store', () => {
  const root = mkdtempSync(join(tmpdir(), 'live-debt-store-'));
  setElanousConfigDir(root);
  try {
    addItem('9.9.9', { id: 'SOURCE', title: 'Source', dispatchKind: 'ops', disposition: 'block', origin: { by: 'generator', generator: 'test', purpose: 'work' } });
    const spec = { cellId: 'SOURCE', version: '9.9.9', boundary: 'server', missingReason: 'no receipt', device: 'judge', universe: 'sim' as const };
    const input = buildLiveDebtChecklistInput(spec, { universe: 'sim', source: 'sim', device: 'judge' }, 'mix: server=sim(judge)');
    // The installed copy carries no docs/: a reference checked there refused the cell.
    expect(input.refs).toBeUndefined();
    expect(input.body).toContain('docs/conductor/RFC-hybrid-sim-real.md');
    ensureLiveDebt('9.9.9', input); ensureLiveDebt('9.9.9', input); ensureLiveDebt('9.9.9', input);
    const rows = listChecklist('9.9.9').items.filter(item => item.id === 'SOURCE-LIVE');
    expect(rows).toHaveLength(1);
    expect(rows[0]?.predecessors).toEqual(['SOURCE']);
    expect(rows[0]?.source).toBe(input.source);
    expect(() => ensureLiveDebt('9.9.9', { ...input, source: 'unrelated' })).toThrow();
  } finally { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
});
