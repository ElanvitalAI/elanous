import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AGY_ACP_HAND_SPEC, runAcpHandTurn } from '../../../acp/acp-hand-runner.js';
import { loadHandTurnLimits, type HandTurnClock } from '../../../acp/hand-turn-clock.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

// The product's landed fake-clock test uses the same injected ACP peer and clock seam.
function fakeClock() {
  let now = 1_700_000_000_000, next = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const clock: HandTurnClock = {
    now: () => now,
    setTimeout: (fn, ms) => { const id = ++next; timers.set(id, { at: now + Math.max(ms, 0), fn }); return id as unknown as ReturnType<typeof setTimeout>; },
    clearTimeout: (id) => { timers.delete(id as unknown as number); },
  };
  const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
  const advance = async (ms: number) => {
    await flush(); const target = now + ms;
    while (true) {
      const due = [...timers.entries()].filter(([, t]) => t.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      timers.delete(due[0]); now = due[1].at; due[1].fn(); await flush();
    }
    now = target; await flush();
  };
  return { clock, advance };
}

type Update = { sessionUpdate: string; [key: string]: unknown };
function turn(cwd: string, ownFolder = false) {
  const fake = fakeClock(); let send: ((u: Update) => void) | undefined;
  let finish: ((result: { stopReason: string }) => void) | undefined;
  let cancelled = 0, calls = 0;
  const result = runAcpHandTurn({
    spec: AGY_ACP_HAND_SPEC, cwd, prompt: 'Work on the synthetic task', clock: fake.clock,
    checkFileActivity: () => false, emit: () => {}, ...(ownFolder ? { ownFolder: cwd } : {}),
    createAgent: () => ({
      start: async () => {}, newSession: async () => 'session', selectSessionModel: async () => null,
      stop: async () => {}, gone: async () => {}, cancel: async () => { cancelled++; },
      prompt: (_id, _content, update) => { send = update as unknown as typeof send; return new Promise((resolve) => { finish = resolve as never; }); },
    }),
  });
  return { ...fake, result, cancelled: () => cancelled,
    say: () => send?.({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Working' } }),
    call: (title: string, rawInput: unknown) => send?.({ sessionUpdate: 'tool_call', toolCallId: `call-${++calls}`, title, rawInput, status: 'completed' }),
    end: () => finish?.({ stopReason: 'end_turn' }) };
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const fail = (reason: string, data: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: JSON.stringify(data) });
  const minute = 60_000, policy = loadHandTurnLimits();
  // #50785 itself landed the 240-minute cap, superseding the checklist's 90 minutes.
  if (policy.maxTotalMs !== 240 * minute || policy.noSignalMs !== 10 * minute) return fail('policy', policy);
  const cwd = join(ctx.universeRoot, 'hand-turn'); mkdirSync(cwd, { recursive: true });
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', timeout: 10_000 }).trim();
  git('init', '-b', 'main'); git('config', 'user.name', 'Simulation'); git('config', 'user.email', 'simulation');
  writeFileSync(join(cwd, 'work.txt'), 'before\n'); git('add', 'work.txt'); git('commit', '-m', 'initial');

  const active = turn(cwd);
  await active.advance(5 * minute); active.say();
  for (let i = 0; i < 6; i++) { await active.advance(25 * minute); active.say(); }
  active.end(); const completed = await active.result;
  if (!completed.ok || completed.endReason !== 'completed' || completed.durationMs !== 155 * minute || active.cancelled()) return fail('active-completion-and-record', completed);

  const cap = turn(cwd);
  await cap.advance(5 * minute); cap.say();
  for (let i = 0; i < 24; i++) { await cap.advance(10 * minute); cap.say(); }
  const capped = await cap.result;
  if (capped.ok || capped.endReason !== 'max_timeout' || capped.durationMs !== policy.maxTotalMs || cap.cancelled() !== 1) return fail('active-total-cap', capped);

  const quiet = turn(cwd);
  await quiet.advance(policy.noSignalMs); const silent = await quiet.result;
  if (silent.ok || silent.endReason !== 'no_signal' || silent.durationMs !== 10 * minute || quiet.cancelled() !== 1) return fail('silent-cut', silent);

  const saved = turn(cwd, true);
  await saved.advance(minute); saved.say(); writeFileSync(join(cwd, 'work.txt'), 'during turn\n');
  await saved.advance(policy.noProgressMs); const cut = await saved.result;
  const refs = git('for-each-ref', '--format=%(refname)', 'refs/elanous/');
  const candidates = refs.split('\n').filter(Boolean);
  const kept = candidates.some((ref) => { try { return git('show', `${ref}:work.txt`) === 'during turn'; } catch { return false; } });
  if (cut.ok || cut.endReason !== 'no_progress' || cut.durationMs !== minute + policy.noProgressMs || !kept) return fail('cut-keeps-work', { cut, refs });
  // HAND-WAIT-IS-NOT-A-LOOP: the body asks every 2.5 seconds how its own background test stands · the same for any other tool is a loop
  const waits = turn(cwd);
  await waits.advance(1_000);
  for (let i = 0; i < 40; i++) { waits.call('Run manage_task', { action: 'status', id: 'task-1' }); await waits.advance(2_500); }
  waits.end(); const waited = await waits.result;
  if (!waited.ok || waits.cancelled()) return fail('waiting-is-not-a-loop', waited);
  const loops = turn(cwd);
  await loops.advance(1_000);
  for (let i = 0; i < 5; i++) { loops.call('Read', { path: 'a' }); await loops.advance(2_500); }
  const looped = await loops.result;
  if (looped.ok || !loops.cancelled() || !looped.failure?.message.includes('loop')) return fail('a-real-loop-still-stops', looped);
  ctx.recorder.event('hand-turn', { completedMs: completed.durationMs, capMs: capped.durationMs, silentMs: silent.durationMs, kept });
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [{ id: 'HAND-TURN-EXTENDS-WHILE-ACTIVE', title: 'Active turns extend, quiet turns stop, and interrupted work is saved', run }];
