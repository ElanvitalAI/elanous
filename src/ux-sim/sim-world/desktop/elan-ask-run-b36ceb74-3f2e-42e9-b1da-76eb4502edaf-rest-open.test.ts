import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { officeFixture } from '../supervisors/win-virtual-office-clones.js';
import { simWorldScenarios as wingridScenarios } from './WINGRID-ADD-OR-CHANGE-ONE-PC.js';
import { runOfficeMemberScene, simWorldScenarios } from './elan-ask-run-b36ceb74-3f2e-42e9-b1da-76eb4502edaf-rest-open.js';
import type { SimWorldScenarioContext } from '../types.js';

test('office member scene measures C1-C4 and passes when all checks succeed', async () => {
  const root = mkdtempSync(join(tmpdir(), 'office-open-scene-'));
  const events: { kind: string; data: Record<string, unknown> }[] = [];
  try {
    const ctx = { universeRoot: root, recorder: { event: (kind: string, data: Record<string, unknown>) => events.push({ kind, data }) } } as unknown as SimWorldScenarioContext;
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result).toEqual({ ok: true });
    expect(events.find(e => e.kind === 'C3')?.data.creationFailed).toBe(true);
    // source: #63934 — failure before group admission stops without retry.
    expect(events.find(e => e.kind === 'C3')?.data.cloneAttempts).toBe(1);
    expect(events.find(e => e.kind === 'C3-preparation')?.data.safePreparationFailure).toBe(true);
    expect(events.find(e => e.kind === 'C1')?.data).toEqual({ measured: true, peerCommands: [], peersIntact: true, removed: true });
    expect(events.find(e => e.kind === 'C2')?.data.measured).toBe(true);
    expect(events.find(e => e.kind === 'C2')?.data.handedBackNow).toBe(true);
    expect(events.find(e => e.kind === 'C2')?.data.waited).toEqual([]);
    expect(events.find(e => e.kind === 'C4')?.data).toEqual({ measured: true, recoverable: true, peersIntact: true, peerCommands: [] });
    expect(events.find(e => e.kind === 'C4-replace')?.data).toEqual({ measured: true, originalIntact: true, aborted: true });
    expect(events.filter(e => e.data.measured === false)).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a Parallels command naming a peer fails the isolation check', async () => {
  const root = mkdtempSync(join(tmpdir(), 'office-open-peer-fail-'));
  const events: { kind: string; data: Record<string, unknown> }[] = [];
  try {
    const ctx = { universeRoot: root, recorder: { event: (kind: string, data: Record<string, unknown>) => events.push({ kind, data }) } } as unknown as SimWorldScenarioContext;
    const leakingFixture: typeof officeFixture = (fixtureRoot, scenario, crash) => {
      const f = officeFixture(fixtureRoot, scenario, crash);
      const run = f.d.run;
      f.d.run = (args, timeoutMs) => {
        if (args[0] === 'delete') {
          const peer = [...f.vms.keys()].find(name => name !== 'sim-base' && name !== 'sim-unrelated' && name !== args[1] && f.ids.get(name) !== args[1]);
          if (peer) f.calls.push(['status', peer]);
        }
        return run(args, timeoutMs);
      };
      return f;
    };
    const result = await runOfficeMemberScene(ctx, leakingFixture);
    expect(result.ok).toBe(false);
    expect(events.find(e => e.kind === 'C1')?.data.measured).toBe(true);
    expect(events.find(e => e.kind === 'C1')?.data.peerCommands).not.toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('office member scenario exposes the published success outcome', async () => {
  const root = mkdtempSync(join(tmpdir(), 'office-open-outcome-'));
  try {
    const ctx = { universeRoot: root, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('WINGRID add E1 stays green alongside masked replace preparation errors', async () => {
  const root = mkdtempSync(join(tmpdir(), 'office-wingrid-e1-'));
  try {
    const events: { kind: string; data: Record<string, unknown> }[] = [];
    const ctx = {
      world: 'desktop',
      scenarioId: wingridScenarios[0]!.id,
      engine: 'legacy',
      seed: 1,
      universeRoot: root,
      random: () => 0,
      recorder: { event: (kind: string, data: Record<string, unknown>) => events.push({ kind, data }) },
    } as unknown as SimWorldScenarioContext;
    expect(await wingridScenarios[0]!.run(ctx)).toEqual({ ok: true });
    const failure = events.find(event => event.kind === 'wingrid.office.add-failure')?.data;
    expect(failure).toMatchObject({ safeError: true, readyCount: 3 });
    expect(failure?.publicError).toContain('Guest preparation failed');
    expect(failure?.publicError).not.toContain('guest doctor failed');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
