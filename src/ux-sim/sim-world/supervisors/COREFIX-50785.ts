import { EventEmitter } from 'node:events';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { AGY_ACP_HAND_SPEC, runAcpHandTurn } from '../../../acp/acp-hand-runner.js';
import type { HandTurnClock } from '../../../acp/hand-turn-clock.js';
import { runCodexExec } from '../../../agent-mission/codex-exec.js';
import { runClaudeHeadless } from '../../../agent-mission/claude-headless.js';
import type { SimWorldScenario } from '../types.js';

const minute = 60_000;
function fakeClock() {
  let now = 1_700_000_000_000, next = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const clock: HandTurnClock = {
    now: () => now,
    setTimeout: (fn, ms) => { const id = ++next; timers.set(id, { at: now + ms, fn }); return id as unknown as ReturnType<typeof setTimeout>; },
    clearTimeout: id => { timers.delete(id as unknown as number); },
  };
  const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
  return { clock, async advance(ms: number) {
    await flush(); const target = now + ms;
    while (true) {
      const item = [...timers].filter(([, v]) => v.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
      if (!item) break;
      timers.delete(item[0]); now = item[1].at; item[1].fn(); await flush();
    }
    now = target; await flush();
  } };
}

type Door = 'acp' | 'codex' | 'claude';
async function openDoor(door: Door, cwd: string, own: boolean, cap?: number) {
  const fake = fakeClock();
  let update: ((u: any) => void) | undefined;
  let finish: (() => void) | undefined;
  let stdout: PassThrough | undefined;
  let result: Promise<any>;
  if (door === 'acp') {
    result = runAcpHandTurn({ spec: AGY_ACP_HAND_SPEC, cwd, prompt: 'work', ...(own ? { ownFolder: cwd } : {}), timeoutMs: cap, clock: fake.clock, checkFileActivity: () => false, emit: () => {},
      createAgent: () => ({ start: async () => {}, newSession: async () => 's', selectSessionModel: async () => null, cancel: async () => {}, stop: async () => {},
        prompt: (_s, _c, cb) => { update = cb; return new Promise(resolve => { finish = () => resolve({ stopReason: 'end_turn' }); }); } }) });
  } else {
    const child = new EventEmitter() as any;
    stdout = new PassThrough();
    Object.assign(child, { pid: 9999, stdin: new PassThrough(), stdout, stderr: new PassThrough(), kill: () => { child.emit('close', null); return true; } });
    const opts = { cwd, prompt: 'work', env: {}, ...(own ? { ownFolder: cwd } : {}), timeoutMs: cap, clock: fake.clock, checkFileActivity: () => false, spawn: () => child };
    result = door === 'codex' ? runCodexExec(opts) : runClaudeHeadless(opts);
  }
  let done = false; result.then(() => { done = true; });
  await fake.advance(0);
  return { ...fake, result, done: () => done, finish: () => finish?.(),
    say: () => door === 'acp' ? update?.({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'working' } }) : stdout?.write(door === 'codex' ? '{"type":"thread.started","thread_id":"t"}\n' : '{"type":"assistant","message":{"content":[{"type":"text","text":"working"}]}}\n'),
    tool: (start: boolean) => door === 'acp' ? update?.({ sessionUpdate: start ? 'tool_call' : 'tool_call_update', toolCallId: 't', status: start ? 'in_progress' : 'completed' }) : stdout?.write(door === 'codex' ? JSON.stringify({ type: start ? 'item.started' : 'item.completed', item: { id: 't', type: 'command_execution' } }) + '\n' : JSON.stringify(start ? { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't' }] } } : { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't' }] } }) + '\n') };
}

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
async function probe(part: string, failures: string[]) {
  const check = (name: string, expected: unknown, observed: unknown) => {
    if (JSON.stringify(expected) !== JSON.stringify(observed)) failures.push(`${part} ${name}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
  };
  for (const door of ['acp', 'codex', 'claude'] as const) {
    try {
      const quiet = await openDoor(door, '/tmp', false);
      await quiet.advance(9 * minute); check(`${door} quiet before 10m`, false, quiet.done());
      await quiet.advance(minute); const q = await quiet.result;
      check(`${door} quiet at 10m`, ['no_signal', 10 * minute], [q.endReason, q.durationMs ?? q.heldMs]);
      const idle = await openDoor(door, '/tmp', false);
      await idle.advance(minute); idle.say(); await idle.advance(29 * minute); check(`${door} idle before 30m`, false, idle.done());
      await idle.advance(minute); const i = await idle.result;
      check(`${door} idle at 30m`, ['no_progress', 31 * minute], [i.endReason, i.durationMs ?? i.heldMs]);
      const active = await openDoor(door, '/tmp', false);
      await active.advance(minute); active.tool(true); await active.advance(238 * minute);
      check(`${door} tool at 239m`, false, active.done()); await active.advance(minute); const a = await active.result;
      check(`${door} cap at 240m`, ['max_timeout', 240 * minute], [a.endReason, a.durationMs ?? a.heldMs]);
      const tool = await openDoor(door, '/tmp', false);
      await tool.advance(minute); tool.tool(true); await tool.advance(35 * minute);
      check(`${door} running tool after 30m`, false, tool.done()); tool.tool(false);
      await tool.advance(29 * minute); check(`${door} ended tool before idle`, false, tool.done());
      await tool.advance(minute); const t = await tool.result;
      check(`${door} ended tool idle`, ['no_progress', 66 * minute], [t.endReason, t.durationMs ?? t.heldMs]);
    } catch (e) { failures.push(`${part} ${door}: expected boundary checks to complete, observed ${String(e)}`); }
  }
  try {
    const continued = await openDoor('acp', '/tmp', false);
    for (let n = 0; n < 8; n++) { await continued.advance(5 * minute); continued.say(); }
    check('activity continues beyond 30m', false, continued.done()); continued.finish();
    const completed = await continued.result;
    check('activity completes with held time', ['completed', 40 * minute], [completed.endReason, completed.durationMs]);
    const capped = await openDoor('acp', '/tmp', false, 90 * minute);
    for (let n = 0; n < 17; n++) { await capped.advance(5 * minute); capped.say(); }
    check('90m cap before boundary', false, capped.done()); await capped.advance(5 * minute);
    const c = await capped.result; check('90m cap at boundary', ['max_timeout', 90 * minute], [c.endReason, c.durationMs]);
  } catch (e) { failures.push(`${part} continued activity: expected completed and 90m cap, observed ${String(e)}`); }
  for (const door of ['acp', 'codex', 'claude'] as const) try {
    const repo = mkdtempSync(join(tmpdir(), 'corefix-50785-'));
    try {
      git(repo, 'init', '-b', 'main'); git(repo, 'config', 'user.name', 'Sim'); git(repo, 'config', 'user.email', 'sim@example.test');
      writeFileSync(join(repo, 'base'), 'base\n'); git(repo, 'add', 'base'); git(repo, 'commit', '-m', 'base');
      const head = git(repo, 'rev-parse', 'HEAD');
      const turn = await openDoor(door, repo, true);
      writeFileSync(join(repo, 'turn.ts'), 'turn\n'); git(repo, 'add', 'turn.ts');
      writeFileSync(join(repo, 'theirs.ts'), 'theirs\n'); git(repo, 'add', 'theirs.ts'); writeFileSync(join(repo, 'theirs.ts'), 'updated\n');
      const index = git(repo, 'ls-files', '--stage'); const status = git(repo, 'status', '--porcelain');
      await turn.advance(10 * minute); const result = await turn.result;
      const refs = git(repo, 'for-each-ref', '--format=%(refname)', 'refs/elanous/cut-turn').split('\n').filter(Boolean);
      const files = refs.length ? git(repo, 'show', '--pretty=format:', '--name-only', refs[0]!).split('\n').filter(Boolean) : [];
      check(`${door} cut reason`, 'no_signal', result.endReason); check(`${door} saved changed work`, ['theirs.ts', 'turn.ts'], files);
      if (refs.length) check(`${door} saved current content`, ['turn', 'updated'], [git(repo, 'show', `${refs[0]}:turn.ts`), git(repo, 'show', `${refs[0]}:theirs.ts`)]);
      check(`${door} branch index and worktree preserved`, [head, index, status], [git(repo, 'rev-parse', 'HEAD'), git(repo, 'ls-files', '--stage'), git(repo, 'status', '--porcelain')]);
    } finally { rmSync(repo, { recursive: true, force: true }); }
  } catch (e) { failures.push(`${part} ${door} concurrent staging: expected saved turn and untouched index, observed ${String(e)}`); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'COREFIX-50785', title: 'Hand turn timing and concurrent staging', async run() {
  const failures: string[] = [];
  for (const part of ['C1', 'E1', 'U1']) await probe(part, failures);
  return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
} }];
