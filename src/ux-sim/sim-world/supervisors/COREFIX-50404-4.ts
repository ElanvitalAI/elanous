import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { loadOpDecide } from '../../../kit/op-decide/index.js';
import type { OpDecidePorts } from '../../../kit/op-decide/live.js';
import { loadMandate } from '../../../kit/op-mandate/index.js';
import { runCeoTick } from '../../../kit/op-mandate/live.js';
import type { SimWorldScenario } from '../types.js';

function seedHealthy(root: string, mandate: ReturnType<typeof loadMandate>) {
  for (const f of mandate.inputs.guardian_diagnosis?.files ?? []) {
    const p = join(root, f);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, '{}');
  }
  for (const f of Object.values(mandate.inputs.elan_reports?.elans ?? {})) {
    const p = join(root, 'loop-agents', f);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, '{}');
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-50404-4',
  title: 'Resending a carried-over order that fails with no-act-door routes through pendingOrders and Director card escalation',
  async run(ctx) {
    const mandate = loadMandate();
    const policy = loadOpDecide();
    const t0 = Date.now();
    const root = mkdtempSync(join(ctx.universeRoot, 'resend-no-act-door-'));
    seedHealthy(root, mandate);
    const ports = { fedKpi: () => ({ landedPerHour: 0, aux: { greens: 100 } }), loadPerCpu: () => 0 };
    const decide: OpDecidePorts = {
      policy,
      crownConflict: () => false,
      deputyOf: () => null,
      triggerOf: () => null,
      worktrees: () => null,
    };

    const r1 = await runCeoTick({
      root, nowMs: t0, version: '0.4.24', mandate, ports, decide,
      door: () => ({ rc: 143, out: 'terminated' }),
    });
    assert.ok(r1.unsent?.length === 1, `expected 1 unsent order on tick 1, got ${JSON.stringify(r1.unsent)}`);
    const owner = r1.unsent[0]!.owner;
    const cause = r1.unsent[0]!.cause;

    const r2 = await runCeoTick({
      root, nowMs: t0 + 15 * 60_000, version: '0.4.24', mandate, ports, decide,
      door: () => ({ rc: 2, out: `msg: no-act-door: ${owner} has none` }),
    });
    assert.ok(
      r2.pendingOrders?.some(p => p.owner === owner && p.cause === cause && p.reason === 'no-act-door' && p.rc === 2 && p.carded),
      `expected pendingOrders with no-act-door and carded on tick 2, got ${JSON.stringify(r2.pendingOrders)}`,
    );
    const inboxPath = join(root, policy.paths.inbox);
    assert.ok(existsSync(inboxPath), 'expected decide inbox to receive Director escalation card');
    assert.ok(readFileSync(inboxPath, 'utf8').includes(`no-act-door:${owner}:${cause}`), 'expected no-act-door card in decide inbox');
    // A different failure cannot be converted into a no-act-door handoff or lose the order.
    const otherRoot = mkdtempSync(join(ctx.universeRoot, 'resend-other-error-'));
    seedHealthy(otherRoot, mandate);
    const first = await runCeoTick({ root: otherRoot, nowMs: t0, version: '0.4.24', mandate, ports, decide,
      door: () => ({ rc: 143, out: 'terminated' }) });
    assert.equal(first.unsent?.length, 1);
    const original = first.unsent![0]!;
    const failed = await runCeoTick({ root: otherRoot, nowMs: t0 + 15 * 60_000, version: '0.4.24', mandate, ports, decide,
      door: () => ({ rc: 7, out: 'transport failed' }) });
    assert.ok(failed.resent?.some(r => r.owner === original.owner && r.cause === original.cause && r.rc === 7));
    assert.deepEqual(failed.unsent?.find(x => x.owner === original.owner && x.cause === original.cause), original, 'non-timeout failure must retain the original order');
    assert.ok(failed.pendingOrders?.some(p => p.owner === original.owner && p.cause === original.cause && p.reason === 'send-failed' && p.rc === 7 && p.carded));
    assert.ok(readFileSync(join(otherRoot, policy.paths.inbox), 'utf8').includes(`send-failed:${original.owner}:${original.cause}`));
    const sent: string[][] = [];
    const recovered = await runCeoTick({ root: otherRoot, nowMs: t0 + 30 * 60_000, version: '0.4.24', mandate, ports, decide,
      door: argv => { sent.push([...argv]); return { rc: 0, out: 'posted #33' }; } });
    assert.deepEqual(sent[0], original.argv);
    assert.ok(recovered.resent?.some(r => r.owner === original.owner && r.cause === original.cause && r.rc === 0));
    ctx.recorder.event('corefix.50404-4.verified', { owner, cause });
    return { ok: true };
  },
}];
