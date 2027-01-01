import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseTrainSituations } from '../../../land-graph/train/adapt.js';
import { superviseRefusals } from '../../../land-graph/train/refusals.js';
import { readHolds, setHold } from '../../../land-graph/land-graph.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-60990-PROOF',
  title: 'Owner holds stay informational alongside actionable refusals',
  async run(ctx) {
    const now = Date.parse('2026-12-26T12:00:00Z');
    const t = parseTrainSituations(readFileSync(join(process.cwd(), 'graphs/land/train-situations.yaml'), 'utf8')).refusals!;
    const makeRows = (car: Record<string, unknown>) => [{ at: new Date(now - 1000).toISOString(), event: 'train.intake-skip', skipped: Array.from({ length: 24 }, (_, i) => ({ pr: 100 + i % 4, ...car })) }];
    const run = (car: Record<string, unknown>) => superviseRefusals({ rows: makeRows(car), history: [], t, nowMs: now, accountable: 'TRAIN-MANAGER', upOf: () => 'COS' });
    const held = run({ why: 'held: owner imposed hold', hold: { head: 'abcdef' } });
    const receipt = run({ why: 'no same-head receipt', lane: 'receipt' });
    const review = run({ why: 'review FAIL', hold: { head: 'abcdef' }, reviewFail: true });
    const unreadable = run({ why: 'held: owner imposed hold', hold: { head: 'abcdef' }, reason: 'pr-unreadable' });
    const heldReceipt = run({ why: 'held: owner imposed hold', hold: { head: 'abcdef' }, lane: 'receipt' });
    if (unreadable.now.total !== 24 || unreadable.acts[0]?.code !== 'pr-unreadable') return { ok: false, diff: `held unreadable refusal lost: ${JSON.stringify(unreadable)}` };
    if (heldReceipt.now.total !== 24 || heldReceipt.acts[0]?.code !== 'no-receipt') return { ok: false, diff: `held receipt refusal lost: ${JSON.stringify(heldReceipt)}` };
    const draft = run({ why: 'held: draft', hold: { head: 'abcdef' } });
    ctx.recorder.event('owner-hold.proof', { held: held.now.total, receipt: receipt.now.total, review: review.acts, draft: draft.now.total });
    if (draft.now.total !== 0 || !draft.now.waits.some(wait => wait.id === 'draft' && wait.owner === 'author' && wait.count === 4)) return { ok: false, diff: `held draft was suppressed: ${JSON.stringify(draft)}` };
    if (held.now.total !== 0 || held.acts.length !== 0 || held.remedies.length !== 0) return { ok: false, diff: `owner hold generated supervision: ${JSON.stringify(held)}` };
    if (receipt.now.total !== 24 || receipt.acts[0]?.act !== 'repair' || receipt.acts[0]?.to !== 'GATE-DESK') return { ok: false, diff: `receipt refusal lost: ${JSON.stringify(receipt)}` };
    if (review.acts[0]?.code !== 'review-must-fix') return { ok: false, diff: `review failure lost: ${JSON.stringify(review)}` };
    const stateRoot = ctx.universeRoot;
    const defaultHold = await simCli(['--test', stateRoot, '--config-dir', stateRoot, 'land', 'hold', '124', '--reason', 'Default owner'], {
      mode: 'spawn', stateRoot, allowPaths: [['land', 'hold']], env: { ELANOUS_TRACK: undefined },
    });
    if (defaultHold.exitCode !== 0 || readHolds(stateRoot)['124']?.by !== 'JUD') return { ok: false, diff: `default hold failed: ${defaultHold.stderr}` };
    const defaultUnhold = await simCli(['--test', stateRoot, '--config-dir', stateRoot, 'land', 'unhold', '124'], {
      mode: 'spawn', stateRoot, allowPaths: [['land', 'unhold']], env: { ELANOUS_TRACK: undefined },
    });
    if (defaultUnhold.exitCode !== 0 || readHolds(stateRoot)['124']) return { ok: false, diff: `default unhold failed: ${defaultUnhold.stderr}` };
    setHold(stateRoot, 123, 'Owner review', 'OP');
    const unhold = (actor: string) => simCli(['--test', stateRoot, '--config-dir', stateRoot, 'land', 'unhold', '123'], {
      mode: 'spawn', stateRoot, allowPaths: [['land', 'unhold']], env: { ELANOUS_TRACK: actor },
    });
    const refused = await unhold('TRAIN-MANAGER');
    if (refused.exitCode === 0 || readHolds(stateRoot)['123']?.by !== 'OP') return { ok: false, diff: 'non-owner cleared OP hold' };
    const cleared = await unhold('OP');
    if (cleared.exitCode !== 0 || readHolds(stateRoot)['123']) return { ok: false, diff: 'OP could not clear own hold' };
    return { ok: true };
  },
}];
