import { simCli } from '../../in-process-cli.js';
import { catalogRouteModelId } from '../../../kit/resource-facts/llm-catalog.js';
import { readFileSync } from 'node:fs';
import { ledgerPath, loadMemoryPolicy, readMemory, recall, recordMemory, reinforce, rememberTreatment, type CaseTreatmentEvent } from '../../../kit/immune/memory-ledger.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { GUARDIAN_DEMOTERS, GUARDIAN_ID, GUARDIAN_SUPERVISOR } from '../../../guardian-agent/body.js';
import { runResidentPulse } from '../../../guardian-agent/pulse.js';
import { recordSubagentAutopsy, subagentAutopsyPort } from '../../../worker/subagent-autopsy.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'IMMUNE-MEMORY-WITHDRAW-DOOR',
  title: 'Withdraw immune memory with a durable reason',
  async run(ctx) {
    const root = ctx.universeRoot;
    const facts = { level: 'L1' as const, body: 'subagent' as const, refusedTools: [], promotionReason: null, brain: catalogRouteModelId('glm'), failureClass: 'agent-failed' };
    const port = subagentAutopsyPort(root);
    const aws10Keys = [
      'subagent-autopsy:aws10-2026-12-22-2003',
      'subagent-autopsy:aws10-2026-12-22-2028-a',
      'subagent-autopsy:aws10-2026-12-22-2028-b',
    ];
    const aws10Signature = JSON.stringify([facts.level, facts.body, facts.failureClass, [], facts.promotionReason, facts.brain]);
    for (const [key, at] of aws10Keys.map((key, i) => [key, ['2026-12-22T20:03:00Z', '2026-12-22T20:28:00Z', '2026-12-22T20:28:30Z'][i]!] as const)) {
      recordMemory({ kind: 'b-memory', key, at, body: { type: 'subagent-autopsy', job: key, signature: aws10Signature, ...facts } }, root);
    }
    recordMemory({ kind: 'b-memory', key: 'subagent-lesson:aws10-false', at: '2026-12-22T20:28:30Z',
      body: { type: 'subagent-lesson', signature: aws10Signature, evidence: aws10Keys, suggestion: 'Do not reuse the false aws10 capsule configuration.' } }, root);
    recordSubagentAutopsy('synthetic-1', facts, port);
    recordSubagentAutopsy('synthetic-2', facts, port);
    const signature = { zone: 'queue' as const, antigen: 'synthetic', cause: 'failure', target: 'job' };
    recordMemory(rememberTreatment({ signature, treatment: { action: 'retry', target: 'job', undo: 'stop' }, reason: 'synthetic' },
      { at: '2026-12-22T20:03:00Z', eventId: 'one', result: 'success' }), root);
    const before = readFileSync(ledgerPath(root), 'utf8');
    const run = (key: string, reason: string) => simCli(['immune', 'withdraw', key, reason],
      { mode: 'spawn', stateRoot: root, configRoot: root, allowPaths: [['immune', 'withdraw']], timeoutMs: 30000 });
    const aws10Withdrawals = await Promise.all(aws10Keys.map((key, i) => run(key, `aws10 false entry ${i + 1}`)));
    const b = await run('queue:synthetic:failure', 'synthetic false treatment');
    const missing = await run('missing', 'not present');
    const raw = readFileSync(ledgerPath(root), 'utf8');
    const rows = readMemory(root);
    const errors: string[] = [];
    if (aws10Withdrawals.some(result => result.exitCode !== 0) || b.exitCode !== 0) errors.push(`withdraw command failed: ${aws10Withdrawals.map(result => result.stderr).join(' ')} ${b.stderr}`);
    if (missing.exitCode === 0 || !missing.stderr.includes('Unknown immune memory key')) errors.push('unknown key was not rejected');
    const invalidations = raw.trimEnd().split('\n').map(line => JSON.parse(line) as { kind?: string; key?: string; body?: { reason?: string } })
      .filter(row => row.kind === 'invalidation');
    if (!raw.startsWith(before) || raw.trimEnd().split('\n').length !== 12 ||
        !aws10Keys.every((key, i) => invalidations.some(row => row.key === key && row.body?.reason === `aws10 false entry ${i + 1}`)) ||
        !invalidations.some(row => row.key === 'queue:synthetic:failure' && row.body?.reason === 'synthetic false treatment')) {
      errors.push('ledger was not appended with three aws10 reasons and the treatment reason');
    }
    if (rows.some(row => aws10Keys.includes(row.key) || row.key === 'subagent-lesson:aws10-false')) errors.push('withdrawn entry or dependent lesson remains');
    if (recall(signature, rows, loadMemoryPolicy(), Date.parse('2026-12-23T00:00:00Z')).kind !== 'miss') errors.push('withdrawn treatment was recalled');

    // The guardian grades a fresh success without a withdrawn false-positive receipt
    // from a different signature. A negative control proves the receipt normally matters.
    const memory = fileMemory(root, { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS });
    const treatment = { action: 'retry', target: 'job', undo: 'stop' };
    const withdrawnSig = { zone: 'queue' as const, antigen: 'withdrawn-grade', cause: 'failure', target: 'job' };
    const controlSig = { ...withdrawnSig, antigen: 'control-grade' };
    for (const sig of [withdrawnSig, controlSig]) recordMemory(reinforce(`queue:${sig.antigen}:failure`,
      { at: '2026-12-22T19:00:00Z', eventId: `false-${sig.antigen}`, result: 'false-positive' }, treatment), root);
    const gradeWithdrawal = await run('queue:withdrawn-grade:failure', 'false negative evidence');
    const revivalSig = { zone: 'queue' as const, antigen: 'withdrawn-revival', cause: 'failure', target: 'job' };
    recordMemory(rememberTreatment({ signature: revivalSig, treatment, reason: 'synthetic' },
      { at: '2026-12-22T19:00:00Z', eventId: 'success-before-revival', result: 'success' }), root);
    const revivalWithdrawal = await run('queue:withdrawn-revival:failure', 'false revival evidence');
    if (revivalWithdrawal.exitCode !== 0 || recall(revivalSig, readMemory(root), loadMemoryPolicy(), Date.parse('2026-12-22T19:30:00Z')).kind !== 'miss') {
      errors.push('withdrawn treatment was still recalled before the guardian pulse');
    }
    const events: CaseTreatmentEvent[] = [withdrawnSig, controlSig, revivalSig].map(sig => ({ signature: sig, treatment,
      outcome: 'success', at: '2026-12-22T20:00:00Z', eventId: `success-${sig.antigen}`, simReplaySha: 'a'.repeat(40) }));
    runResidentPulse({ stateRoot: root, memory, now: new Date('2026-12-22T20:01:00Z'), treatmentEvents: () => events,
      onlySub: 'keys', probes: () => [], fuelSnapshot: () => null, credentials: () => [], scanSecrets: () => [],
      refreshFuel: () => {}, supervisors: () => [], post: () => 1, heavy: () => { throw new Error('Unexpected heavy probe'); }, beat: () => {} });
    const grades = readFileSync(ledgerPath(root), 'utf8').trimEnd().split('\n').map(line => JSON.parse(line) as { body: { eventId?: string; grade?: string } });
    const recalledAfterWithdraw = recall(withdrawnSig, readMemory(root), loadMemoryPolicy(), Date.parse('2026-12-22T20:02:00Z'));
    if (gradeWithdrawal.exitCode !== 0 || grades.find(row => row.body.eventId === 'success-withdrawn-grade')?.body.grade !== 'auto' ||
        grades.find(row => row.body.eventId === 'success-control-grade')?.body.grade !== 'owner-confirm' ||
        recalledAfterWithdraw.kind !== 'hit' || recalledAfterWithdraw.row.body.grade !== 'auto') errors.push('guardian grading counted withdrawn negative evidence or missed control');
    const revived = recall(revivalSig, readMemory(root), loadMemoryPolicy(), Date.parse('2026-12-22T20:01:00Z'));
    if (revived.kind !== 'hit' || revived.row.body.lastSuccess !== '2026-12-22T20:00:00Z' || revived.row.body.grade !== 'auto') {
      errors.push('guardian pulse did not make the independent receipt recallable');
    }

    // Exercise the real signature comparison path: a withdrawn first failure must
    // not combine with a new failure of that brain to create another lesson.
    const secondWithdrawal = await run('subagent-autopsy:synthetic-2', 'false comparison evidence');
    const other = { ...facts, brain: 'fixture-other' };
    recordSubagentAutopsy('other-1', other, port);
    recordSubagentAutopsy('other-2', other, port);
    const afterComparison = port.read();
    const lessons = afterComparison.filter(row => row.body.type === 'subagent-lesson');
    const rawLessons = readFileSync(ledgerPath(root), 'utf8').trimEnd().split('\n')
      .map(line => JSON.parse(line) as { body: { type?: string; signature?: string } })
      .filter(row => row.body.type === 'subagent-lesson');
    if (secondWithdrawal.exitCode !== 0 || lessons.length !== 1 || !String(lessons[0]?.body.signature).includes('fixture-other') || rawLessons.length !== 3 ||
        lessons.some(row => String(row.body.signature).includes(facts.brain))) {
      errors.push('per-brain lesson comparison counted withdrawn evidence');
    }
    if (errors.length) return simWorldFailure(errors.join('; '), '');
    ctx.recorder.event('withdrawals', { commands: 4, aws10FalseEntries: 3, unknownRejected: true });
    return { ok: true };
  },
}];
