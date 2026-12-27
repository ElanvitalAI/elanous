// CORE-FINDINGS-RESOURCE-LEDGER-REST-C2 — registered off temporary actors retain their declaration through compaction.
// The scene enters through recordWorldEvents and compactResourceLedger, using only fake ledger files under universeRoot.
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compactResourceLedger, parseCompactPolicy } from '../../../resource-ledger/compact.js';
import { compactPolicyPath } from '../../../resource-ledger/compact.js';
import { readResourceLedger, recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const NOW = new Date('2026-12-06T06:00:00.000Z');
const oldAt = new Date(NOW.getTime() - 40 * 3_600_000).toISOString();
const oldTransient = {
  event: 'world-actor' as const, at: oldAt, by: 'sweep',
  actor: { id: 'process:expired-no-owner', kind: 'process' as const, mode: 'owner' as const, registered: false, declaredState: 'off' as const, scope: 'sim', meta: {} },
};

function declaration(state: 'off' | 'live', at: string) {
  return {
    event: 'world-actor' as const,
    at,
    by: 'owner-seat',
    actor: state === 'off'
      ? { id: 'process:sim-temporary', kind: 'process' as const, mode: 'owner' as const, registered: true, declaredState: 'off' as const, owner: 'OWNER-7', purpose: 'temporary fixture', host: 'sim-host', meta: { registryToken: 'registration-7' } }
      : { id: 'process:sim-temporary', kind: 'process' as const, mode: 'owner' as const, declaredState: 'live' as const },
  };
}

function makeLedger(root: string): string {
  const dir = mkdtempSync(join(root, 'ledger-'));
  mkdirSync(join(dir, 'resource-ledger'), { recursive: true });
  const path = join(dir, 'resource-ledger', 'events.jsonl');
  writeFileSync(path, [declaration('off', oldAt), oldTransient].map(row => `${JSON.stringify(row)}\n`).join(''));
  return path;
}

function revive(path: string): { before: number; after: number; patchKeys: string[]; actor: ReturnType<typeof foldWorld>['actors'][number] | undefined } {
  const before = readResourceLedger(path).length;
  recordWorldEvents([declaration('live', NOW.toISOString())], path);
  const rows = readResourceLedger(path);
  const patch = rows.at(-1)!;
  const patchKeys = patch.event === 'world-actor' ? Object.keys(patch.actor).sort() : [];
  return { before, after: rows.length, patchKeys, actor: foldWorld(rows, NOW).actors.find(row => row.id === 'process:sim-temporary') };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CORE-FINDINGS-RESOURCE-LEDGER-REST-C2',
  title: 'Registered off temporary actors revive with their owner and registration fields',
  async run(ctx) {
    {
    const now = new Date('2026-12-26T00:00:00Z');
    const policy = { ...parseCompactPolicy(readFileSync(compactPolicyPath(), 'utf8')), minBytes: 0 };
    for (const timing of ['during', 'after'] as const) {
      const dir = join(ctx.universeRoot, timing, 'resource-ledger'); mkdirSync(dir, { recursive: true });
      const path = join(dir, 'events.jsonl');
      const row = (actor: object, at = '2026-01-01T00:00:00Z') => JSON.stringify({ event: 'world-actor', at, by: 'owner:alice', actor }) + '\n';
      writeFileSync(path, row({ id: 'process:a', kind: 'process', mode: 'owner', registered: true, owner: 'alice', purpose: 'worker', meta: { ticket: 'T-42' } })
        + row({ id: 'process:a', kind: 'process', mode: 'owner', declaredState: 'off' })
        + row({ id: 'process:unregistered', kind: 'process', mode: 'owner', declaredState: 'off' }));
      const patch = row({ id: 'process:a', kind: 'process', mode: 'owner', declaredState: 'live' }, now.toISOString());
      const report = compactResourceLedger(path, policy, now, timing === 'during' ? { beforeLock: () => appendFileSync(path, patch) } : {});
      if (timing === 'after') appendFileSync(path, patch);
      const actors = foldWorld(readResourceLedger(path), now).actors;
      const actor = actors.find(a => a.id === 'process:a');
      if (report.outcome !== 'compacted' || actor?.state !== 'live' || actor.registered !== true || actor.owner !== 'alice' || actor.purpose !== 'worker' || actor.meta.ticket !== 'T-42')
        return simWorldFailure(`${timing}: expected live registered actor with owner alice, purpose worker and ticket T-42; observed ${JSON.stringify({ report, actor })}`);
      if (actors.some(a => a.id === 'process:unregistered')) return simWorldFailure(`${timing}: unregistered off actor was not retired`);
    }
    ctx.recorder.event('reactivation.checked', { timings: ['during', 'after'] });
    }
    const policy = parseCompactPolicy(readFileSync(compactPolicyPath(), 'utf8'));
    const failures: string[] = [];
    const check = (label: string, ok: boolean) => { if (!ok) failures.push(label); };
    const duringPath = makeLedger(ctx.universeRoot);
    let duringPatch: ReturnType<typeof revive> | undefined;
    const during = compactResourceLedger(duringPath, { ...policy, minBytes: 0 }, NOW, {
      beforeLock: () => { duringPatch = revive(duringPath); },
    });
    check(`during compaction completes (${during.outcome}: ${during.why ?? 'no reason'})`, during.outcome === 'compacted');
    check('during revival is one appended status-only patch', !!duringPatch && duringPatch.after === duringPatch.before + 1 && JSON.stringify(duringPatch.patchKeys) === JSON.stringify(['declaredState', 'id', 'kind', 'mode']));
    check('during fold restores owner and registration', duringPatch?.actor?.declaredState === 'live' && duringPatch.actor.owner === 'OWNER-7' && duringPatch.actor.registered === true && duringPatch.actor.meta.registryToken === 'registration-7');

    const afterPath = makeLedger(ctx.universeRoot);
    const compacted = compactResourceLedger(afterPath, { ...policy, minBytes: 0 }, NOW);
    const after = revive(afterPath);
    check('completion compaction completes', compacted.outcome === 'compacted');
    check('after revival is one appended status-only patch', after.after === after.before + 1 && JSON.stringify(after.patchKeys) === JSON.stringify(['declaredState', 'id', 'kind', 'mode']));
    check('after fold restores owner and registration', after.actor?.declaredState === 'live' && after.actor.owner === 'OWNER-7' && after.actor.registered === true && after.actor.meta.registryToken === 'registration-7');

    ctx.recorder.event('resource-ledger.compact.revival', { during: during.outcome, after: compacted.outcome, patches: 2, fieldsRestored: ['owner', 'registered', 'meta.registryToken'] });
    ctx.recorder.event('simkit.metric', { tasks: 6, completed: failures.length === 0 ? 6 : 0, hints: 0, calls: 6, costUsd: 0, timeMs: 1 });
    return failures.length ? simWorldFailure(failures[0]!, failures.join('\n')) : { ok: true };
  },
}];
