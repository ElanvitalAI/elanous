import { AgentRegistry } from '../../../agent/registry.js';
import { createSubagentCapsuleFleetDriver } from '../../../worker/fleet-subagent-capsule.js';
import type { RunCapsuleBody } from '../../../worker/residence-hands.js';
import { captainCodeStart, type CaptainCodePorts } from '../../../kit/elan-organ/captain-code.js';
import type { LiveElanRequest } from '../../../kit/elan-organ/live.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

async function bodyEnd(ctx: SimWorldScenarioContext, input: { text?: string; error?: string; aborted?: boolean }) {
  const registry = new AgentRegistry();
  const task = registry.register({ name: 'test', systemPrompt: '' }, 'goal');
  task.state = input.aborted ? 'aborted' : input.error ? 'error' : 'done';
  task.error = input.error;
  registry.spawn = (() => ({ task, events: (async function* () { yield { type: 'done' as const, text: input.text ?? '' }; })() })) as typeof registry.spawn;
  let run!: RunCapsuleBody;
  createSubagentCapsuleFleetDriver(registry, () => ({ definition: { name: 'test', systemPrompt: '' }, tools: [], dispatchTool: async () => '' }), undefined, {}, {}, ((body: RunCapsuleBody) => { run = body; return {} as never; }) as never);
  const controller = new AbortController();
  if (input.aborted) controller.abort();
  return run({ goal: 'goal', cwd: ctx.universeRoot, signal: controller.signal, workdir: { workspace: { level: 'L0', tag: 'test' }, body: { id: 'test' } } as never });
}

async function completed(mask: number, receipt: 'valid' | 'invalid' | 'wrong-branch' = 'valid') {
  const base = 'a'.repeat(40), head = 'b'.repeat(40), calls: string[] = [];
  const git: NonNullable<CaptainCodePorts['git']> = args => { calls.push(args[0]); if (args[0] === 'ls-remote') return `${head}\t${args[4]}`; if (args[0] === 'rev-list') return '1'; if (args[0] === 'diff') return 'changed.ts\0'; return ''; };
  const ports: CaptainCodePorts = { code: () => true, source: () => ({ branch: 'member', base }), room: () => ({ slots: { worker: 1 }, skipped: [] }), localHost: 'captain', sleep: async () => {}, ...(mask & 1 ? {} : { git }), remote: { leaseMs: 1, ready: async () => true, run: async (_host, goal) => ({ state: 'finished', envelope: { state: 'done', summary: 'finished', pid: mask & 2 ? undefined : 123, selectedBrain: mask & 4 ? undefined : { model: 'codex:test', provider: 'codex', billing: 'subscription' }, answeredBy: [{ provider: 'codex', model: 'test' }], code: receipt === 'invalid' ? undefined : { kind: 'CODE', branch: receipt === 'wrong-branch' ? 'other' : goal.branch!, base, head, files: ['changed.ts'], tests: { head, command: 'test', exitCode: 0, receipt: 'passed' } } } } as any) } };
  const request: LiveElanRequest = {
    organ: 'captain', lease: 'lease', role: 'code', lane: null, template: 'code', goal: 'make it',
    units: [{ id: 'unit', verb: 'make', goal: 'make it' }],
    brain: { declared: 'codex:test', grade: null, route: 'codex:test', family: 'codex', channel: 'native', model: 'codex:test', skipped: [] },
  };
  const result = await captainCodeStart(async () => { throw new Error('local must not run'); }, ports)(request);
  if ('refused' in result) throw new Error(result.refused);
  return { end: await result.done, calls };
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const check = (condition: unknown, message: string) => { if (!condition) throw new Error(message); };
  try {
    const secret = 'sk-proj-abcdefghijklmnop123456789';
    const failed = await bodyEnd(ctx, { error: `model refused\n${secret} ${'x'.repeat(500)}` });
    check(failed.state === 'blocked' && failed.reason.startsWith('subagent incomplete or aborted: model refused') && failed.reason.includes('sk-proj-***') && !failed.reason.includes(secret) && !/[\r\n]/.test(failed.reason) && failed.reason.length === 300, 'failure cause must be redacted, single-line and capped');
    const incomplete = await bodyEnd(ctx, { text: '[subagent incomplete · reason: continue cap 2 spent · continued 2x]' });
    check(incomplete.state === 'blocked' && incomplete.reason.includes('continue cap 2 spent'), 'incomplete cause missing');
    const stopped = await bodyEnd(ctx, { aborted: true });
    check(stopped.state === 'blocked' && stopped.reason.includes('fleet stopped it'), 'stop cause missing');
    const blocked = await bodyEnd(ctx, { text: `CHILD_HARNESS_END blocked denied ${secret} ${'x'.repeat(500)}`, error: 'other' });
    check(blocked.state === 'blocked' && blocked.reason.startsWith('the body ended blocked: denied sk-proj-***') && blocked.reason.length === 300 && !blocked.reason.includes(secret), 'explicit blocked cause missing');
    for (let mask = 1; mask < 8; mask++) {
      const result = await completed(mask);
      const missing = [mask & 1 && 'git port', mask & 2 && 'worker pid', mask & 4 && 'brain receipt (selectedBrain)'].filter(Boolean).join(', ');
      check(result.end.verdict === 'failed' && result.end.reason === `Missing remote CODE prerequisites: ${missing}` && result.calls.length === 0, `missing prerequisites ${mask}`);
    }
    const good = await completed(0);
    check(good.end.verdict === 'done' && good.end.reason === 'finished' && good.calls.join(',') === 'check-ref-format,remote,ls-remote,fetch,merge-base,rev-list,diff', 'valid receipt rejected');
    for (const [receipt, reason] of [['invalid', 'Invalid CODE range, files or test receipt'], ['wrong-branch', 'CODE branch does not match the assigned member branch']] as const) {
      const result = await completed(0, receipt);
      check(result.end.verdict === 'failed' && result.end.reason === reason, `receipt gate changed: ${receipt}`);
    }
    ctx.recorder.event('fleet-refusal-names-cause', { missingCombinations: 7, failureLimit: 300, tests: 2 });
    return { ok: true };
  } catch (error) { const reason = error instanceof Error ? error.message : String(error); return { ok: false, reason, diff: reason }; }
}
export const simWorldScenarios: SimWorldScenario[] = [{ id: 'FLEET-REFUSAL-NAMES-CAUSE', title: 'Fleet failure causes and remote CODE refusals name their missing prerequisites', run }];
