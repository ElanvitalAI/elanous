import { createOfficeWindowsStepRunner, type OfficeHumanCard, type OfficeStep } from '../../../rtcu/office-windows-step-runner.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-50007', title: 'Office handoff generations and duplicate delivery outcomes',
  async run(ctx) {
    const failures: string[] = [];
    const check = (part: string, expected: unknown, actual: unknown) => {
      if (JSON.stringify(expected) !== JSON.stringify(actual)) failures.push(`${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`);
    };
    const step: OfficeStep = { ref: { run: `run-${ctx.seed}`, graph: 'office', node: 'windows' }, pc: 'pc', step: 'install' };
    let card: OfficeHumanCard | undefined;
    let resumes = 0;
    const runner = createOfficeWindowsStepRunner(step.ref.run, {
      execute: async () => ({ status: 'needs-human', reason: 'secure-desktop' }),
      ready: async () => true,
      resume: async () => ++resumes === 1 ? { status: 'needs-human', reason: 'secure-desktop' } : { status: 'done' },
      abort() {}, upsertCard(c) { card = c; }, transition() {}, schedule: () => () => {},
    });
    await runner.run(step);
    const old = { runId: step.ref.run, ...card!.targets[0] };
    const duplicatePaused = await runner.run(step).then(v => v?.status ?? 'success-without-result', () => 'rejected');
    check('C1 duplicate paused', 'needs-human', duplicatePaused);
    check('E1 duplicate paused', 'needs-human', duplicatePaused);
    check('U1 duplicate paused', 'needs-human', duplicatePaused);
    await runner.humanActed(old);
    const current = { runId: step.ref.run, ...card!.targets[0] };
    const stale = await runner.humanActed(old);
    const fresh = await runner.humanActed(current);
    const again = await runner.humanActed(current);
    check('C1 stale reply', false, stale);
    check('E1 stale reply', false, stale);
    check('U1 stale reply', false, stale);
    check('C1 fresh reply', [true, false, 2], [fresh, again, resumes]);
    check('E1 fresh reply', [true, false, 2], [fresh, again, resumes]);
    check('U1 fresh reply', [true, false, 2], [fresh, again, resumes]);
    check('U1 real handoff', ['resolved', 2], [card!.status, resumes]);

    const failure = new Error('execute-failed');
    let executes = 0;
    const bad = createOfficeWindowsStepRunner(step.ref.run, {
      execute: async () => { executes++; throw failure; }, ready: async () => true,
      resume: async () => ({ status: 'done' }), abort() {}, upsertCard() {}, transition() {}, schedule: () => () => {},
    });
    await bad.run(step).catch(() => {});
    const repeated = await bad.run(step).then(() => 'success', e => e.message);
    check('C1 duplicate failed', ['execute-failed', 1], [repeated, executes]);
    check('E1 duplicate failed', ['execute-failed', 1], [repeated, executes]);
    check('U1 duplicate failed', ['execute-failed', 1], [repeated, executes]);

    const events: string[] = [];
    let failTransition = true;
    const broken = createOfficeWindowsStepRunner(step.ref.run, {
      execute: async () => ({ status: 'done' }), ready: async () => true,
      resume: async () => ({ status: 'done' }), abort() {}, upsertCard() {}, schedule: () => () => {},
      transition(_s, status) { events.push(status); if (status === 'running' && failTransition) { failTransition = false; throw new Error('transition-failed'); } },
    });
    await broken.run(step).catch(() => {});
    const next = await broken.run({ ...step, step: 'next' }).then(() => 'done', e => e.message);
    check('C1 transition cleanup', ['done', true], [next, events.includes('failed')]);
    check('E1 transition cleanup', ['done', true], [next, events.includes('failed')]);
    check('U1 transition cleanup', ['done', true], [next, events.includes('failed')]);
    if (failures.length) return simWorldFailure(failures.join('\u2028'), failures.join('\u2028'));
    return { ok: true };
  },
}];
