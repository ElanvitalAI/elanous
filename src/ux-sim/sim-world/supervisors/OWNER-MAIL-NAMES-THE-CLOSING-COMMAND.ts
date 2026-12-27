import { join } from 'node:path';
import { closeFailure, failures, submitFailure, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { changeTrigger, openTriggerRegistry, registerTrigger, setTriggerStage } from '../../../loops/trigger-registry.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export async function ownerMailClosingCases(root: string) {
  const now = Date.parse('2026-12-22T09:00:00Z');
  const original = 'OWNER-ORIGINAL';
  const db = openTriggerRegistry(root);
  try {
    for (const graphId of ['fixture-owner-change', 'fixture-retired']) registerTrigger(db, {
      graphId, owner: original, file: 'fixture.yaml', cron: '* * * * *',
      goal: { kind: 'file-mtime', path: '{stateRoot}/fixture-proof' }, goalDeadlineMin: 1,
      maxAttempts: 1, backoffSec: [1], cutoverAfter: 0, staleAfterMin: 1,
    }, { now: new Date(now) });
  } finally { db.close(); }
  const ids = [] as string[];
  for (const ref of ['fixture-owner-change', 'fixture-retired']) {
    const row = await submitFailure('Synthetic loop tick failed', { kind: 'loop', ref, evidence: 'node=tick run=fixture' }, root, now);
    ids.push(row.id);
  }
  await sweepFailures(root, now + 1, { brain: async () => 'P1 long STRUCTURAL' });
  const routed = failures(root).filter(r => ids.includes(r.id));
  const store = openMsgStore(join(root, 'msg', 'messages.db'));
  let body: string;
  try { body = store.findByProvenanceKey(`failure:${ids[0]}:LOOP-OWNER:${original}`)?.body ?? ''; }
  finally { store.close(); }
  const registry = openTriggerRegistry(root);
  try {
    changeTrigger(registry, 'fixture-owner-change', 'owner', 'TC', 'fixture', 'ownership changed', new Date(now + 2));
    setTriggerStage(registry, 'fixture-retired', 'retired', new Date(now + 2));
  } finally { registry.close(); }
  const closed = [];
  for (const id of ids) closed.push(await closeFailure(id, 'PR merged #123', root, now + 3));
  return {
    routed: routed.map(r => ({ owner: r.owner, status: r.status })),
    body,
    command: `eln fail close ${ids[0]} --evidence 'test green <receipt>'`,
    closed: closed.map(r => ({ owner: r?.owner, status: r?.status, proof: r?.proof })),
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OWNER-MAIL-NAMES-THE-CLOSING-COMMAND',
  title: 'Owner mail names closure and ownership survives registry changes',
  async run(ctx) {
    try {
      const result = await ownerMailClosingCases(join(ctx.universeRoot, `owner-mail-${ctx.seed}`));
      const checks = {
        routed: result.routed.length === 2 && result.routed.every(r => r.owner === 'OWNER-ORIGINAL' && r.status === 'routed'),
        mail: result.body.includes(result.command),
        ownerChanged: result.closed[0]?.owner === 'OWNER-ORIGINAL' && result.closed[0]?.status === 'closed' && result.closed[0]?.proof === 'PR merged #123',
        retired: result.closed[1]?.owner === 'OWNER-ORIGINAL' && result.closed[1]?.status === 'closed' && result.closed[1]?.proof === 'PR merged #123',
      };
      ctx.recorder.event('owner-mail-closing', { checks, ...result });
      if (Object.values(checks).some(ok => !ok)) return simWorldFailure('owner-mail-closing', JSON.stringify({ checks, ...result }));
      return { ok: true };
    } catch (error) { return simWorldFailure('owner-mail-closing', String(error)); }
  },
}];
