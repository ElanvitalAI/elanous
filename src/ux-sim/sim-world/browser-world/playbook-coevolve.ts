import { stringify } from 'yaml';
import {
  BrowserPlaybooks,
  type PlaybookEvent,
  type PlaybookStep,
  type PlaybookStepResult,
  type SitePlaybook,
} from '../../../browser-world/playbook-coevolve.js';
import { parseWorldPolicy } from '../../../browser-world/policy.js';
import { StepLedger } from '../../../browser-world/receipts.js';
import type { SimWorldScenario } from '../types.js';

const origin = new URL('https://playbook.example.test');
const actorId = 'synthetic-browser-tab';
type Command = PlaybookStep | { action: 'snapshot' };
type Emit = (name: string, data: Record<string, unknown>) => void;

function fakeTab(emit: Emit) {
  let page = 'home';
  let filled = false;
  return {
    inbox(command: Command): PlaybookStepResult {
      let ok = true;
      const precondition = 'precondition' in command ? command.precondition : undefined;
      if (precondition && !(
        (page === 'login' && precondition === '#form') || (page === 'login' && filled && precondition === '#valid-name')
      )) {
        ok = false;
      } else if (command.action === 'snapshot') {
        // Explore the current page before choosing the next action.
      } else if (page === 'home' && command.action === 'click' && command.selector === '#login') {
        page = 'login';
      } else if (page === 'login' && command.action === 'type' && command.selector === '#name' && command.input === 'displayName') {
        filled = true;
      } else if (page === 'login' && filled && command.action === 'click' && ['#submit', '#continue'].includes(command.selector)) {
        page = 'loading';
      } else if (page === 'loading' && command.action === 'wait' && command.selector === '#welcome') {
        page = 'done';
      } else {
        ok = false;
      }
      emit('browser.tab.step', { actorId, action: command.action, page, ok });
      return ok ? { ok } : { ok, reason: 'Command does not match the current page' };
    },
    complete: () => page === 'done',
  };
}

export function createPlaybookReplayActor(site: string, emit: Emit = () => {}) {
  if (site !== origin.host) return null;
  return {
    async send(actor: string, playbook: SitePlaybook) {
      const tab = fakeTab((name, data) => emit(name, { ...data, actorId: actor }));
      const results = playbook.steps.map(step => tab.inbox(step));
      if (!tab.complete() && results.every(step => step.ok) && results.length > 0) {
        results[results.length - 1] = { ok: false, reason: 'The replay did not reach the welcome page' };
      }
      return results;
    },
  };
}

const learnedSteps: PlaybookStep[] = [
  { action: 'click', selector: '#login' },
  { action: 'type', selector: '#name', precondition: '#form', input: 'displayName' },
  { action: 'click', selector: '#submit', precondition: '#valid-name' },
  { action: 'wait', selector: '#welcome' },
];

function recordRun(ledger: StepLedger, run: string, commands: Command[], emit: Emit) {
  const tab = fakeTab(emit);
  for (const command of commands) {
    const result = tab.inbox(command);
    ledger.record({
      run, actorId, surface: 'desktop', kind: 'act', action: command.action, url: origin.href,
      title: 'Fake login', input: 'selector' in command ? command.selector : '', status: result.ok ? 'ok' : 'failed',
      result: result.reason ?? 'Completed step', ms: 0,
    });
  }
  if (!tab.complete()) throw new Error('Browser run did not reach the welcome page');
  return commands.length;
}

function completeRun(ledger: StepLedger, run: string, commands: Command[], emit: Emit) {
  const steps = recordRun(ledger, run, commands, emit);
  ledger.completeRun(run, actorId, origin.href);
  return steps;
}

function distill(_prompt: string, trajectory: unknown): Promise<string> {
  const input = trajectory as { site: string; steps: { action: string; selector?: string }[] };
  if (input.site !== origin.host) throw new Error('The trajectory belongs to the wrong site');
  const steps = input.steps.filter(step => step.selector).map(step => ({
    ...step,
    ...(step.action === 'type' && { input: 'displayName', precondition: '#form' }),
    ...(step.selector === '#submit' && { precondition: '#valid-name' }),
  }));
  return Promise.resolve(stringify({ site: input.site, steps }));
}

function replaceSelector(playbook: SitePlaybook, from: string, to: string): SitePlaybook {
  return { ...playbook, steps: playbook.steps.map(step => step.selector === from ? { ...step, selector: to } : step) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BROWSER-PLAYBOOK-COEVOLVE',
  title: 'Learn a site from receipts, reuse its verified steps, and keep a verified human correction',
  engines: ['graph'],
  async run(ctx) {
    const emit: Emit = (name, data) => ctx.recorder.event(name, data);
    const policy = parseWorldPolicy();
    const ledger = new StepLedger(ctx.universeRoot, policy);
    const service = new BrowserPlaybooks(ctx.universeRoot, policy);
    const minSuccesses = policy.playbooks!.minSuccesses;
    const target = { actorId, site: origin.host };
    const replayActor = createPlaybookReplayActor(target.site, emit)!;
    let replayCount = 0;
    const events: PlaybookEvent[] = [];
    const publish = (event: PlaybookEvent) => {
      events.push(event);
      emit(event.type, { ...event });
    };
    const effects = {
      distill,
      replay(actor: string, playbook: SitePlaybook) {
        if (actor !== actorId) throw new Error('Playbook replay reached the wrong actor');
        replayCount++;
        return replayActor.send(actor, playbook);
      },
      async review(_actor: string, playbook: SitePlaybook) { return playbook; },
      publish,
    };

    ctx.recorder.step('Reject unfinished and failed trajectories before distillation');
    recordRun(ledger, 'unfinished', learnedSteps, emit);
    ledger.completeRun('unfinished', 'another-tab', origin.href);
    completeRun(ledger, 'failed', [{ action: 'click', selector: '#missing' }, ...learnedSteps], emit);
    for (const [runId, reason] of [
      ['unfinished', 'The actor run has no completion marker for this site after its final step.'],
      ['failed', 'The actor run contains an unsuccessful step.'],
    ]) {
      let distilled = false;
      const rejected = await service.learn({ ...target, runId }, {
        ...effects,
        distill(prompt, trajectory) {
          distilled = true;
          return distill(prompt, trajectory);
        },
      });
      if (distilled || rejected.promoted || service.read(target, publish)
        || !events.some(event => event.type === 'browser.playbook.autopsy'
          && event.actorId === actorId && event.runId === runId && event.stage === 'read-trajectory' && event.reason === reason)) {
        return { ok: false, diff: `Trajectory ${runId} did not fail closed at the read step` };
      }
    }

    ctx.recorder.step('Discover the login flow and learn it from persisted receipts');
    const slow = completeRun(ledger, 'discovery', learnedSteps.flatMap<Command>(step => [{ action: 'snapshot' }, step]), emit);
    const trained = await service.learn({ ...target, runId: 'discovery' }, effects);
    const receptor = new BrowserPlaybooks(ctx.universeRoot, policy);
    const learned = receptor.read(target, publish);
    if (!trained.promoted || !learned || replayCount !== minSuccesses) {
      return { ok: false, diff: 'The first fact was not promoted after the policy-required replay successes' };
    }

    ctx.recorder.step('Use the world fact in a fresh browser tab');
    const fast = completeRun(ledger, 'reuse', learned.playbook.steps, emit);
    emit('simkit.metric', { discoverySteps: slow, reusedSteps: fast });
    if (fast !== learnedSteps.length || fast >= slow) {
      return { ok: false, diff: 'The reused playbook did not complete the task in fewer steps' };
    }

    ctx.recorder.step('Verify and persist a person’s selector correction');
    const corrected = await service.learn({ ...target, runId: 'reuse' }, {
      ...effects,
      async review(actor, playbook) {
        if (actor !== actorId) throw new Error('The review reached the wrong actor');
        return replaceSelector(playbook, '#submit', '#continue');
      },
    });
    const revised = receptor.read(target, publish);
    if (!corrected.promoted || revised?.revision !== learned.revision + 1 || revised.source !== 'person'
      || replayCount !== 3 * minSuccesses
      || !revised.playbook.steps.some(step => step.selector === '#continue')) {
      return { ok: false, diff: 'The verified person correction is missing from the next revision' };
    }

    ctx.recorder.step('Reject a step that fails replay and preserve the promoted revision');
    completeRun(ledger, 'drift', revised.playbook.steps, emit);
    const rejected = await service.learn({ ...target, runId: 'drift' }, {
      ...effects,
      async distill(prompt, trajectory) {
        return (await distill(prompt, trajectory)).replace('#continue', '#removed');
      },
      async review() { throw new Error('A failed candidate reached the person'); },
    });
    const wrongActor = await service.learn({ ...target, actorId: 'another-tab', runId: 'drift' }, {
      ...effects,
      async distill() { throw new Error('An unrelated actor’s receipts reached the model'); },
    });
    const beforeCorrection = replayCount;
    const invalidCorrection = await service.learn({ ...target, runId: 'drift' }, {
      ...effects,
      async review(_actor, playbook) {
        return replaceSelector(playbook, '#continue', '#removed');
      },
    });
    const retained = receptor.read(target, publish);
    const replayAutopsies = events.filter(event => event.type === 'browser.playbook.autopsy'
      && event.actorId === actorId && event.runId === 'drift');
    if (replayAutopsies.length !== 2 || replayAutopsies.some(event => event.stage !== 'verify'
      || event.reason !== 'Command does not match the current page')) {
      return { ok: false, diff: 'Replay autopsy did not preserve the verify stage and replay failure cause' };
    }
    if (rejected.promoted || wrongActor.promoted || invalidCorrection.promoted || retained?.revision !== revised.revision
      || !retained.playbook.steps.some(step => step.selector === '#continue')) {
      return { ok: false, diff: 'A failed replay or unrelated actor changed the last verified world fact' };
    }
    if (replayCount !== beforeCorrection + minSuccesses + 1) {
      return { ok: false, diff: 'The person’s invalid correction was not replayed' };
    }
    if (!events.some(event => event.type === 'browser.playbook.autopsy'
      && event.actorId === 'another-tab' && event.stage === 'read-trajectory')) {
      return { ok: false, diff: 'The unrelated actor did not stop at the trajectory read' };
    }
    for (const type of ['browser.playbook.learn', 'browser.playbook.use', 'browser.playbook.promoted', 'browser.playbook.autopsy']) {
      if (!events.some(event => event.type === type && event.actorId === actorId)) {
        return { ok: false, diff: `Missing ${type} event for the browser actor` };
      }
    }
    return { ok: true };
  },
}];
