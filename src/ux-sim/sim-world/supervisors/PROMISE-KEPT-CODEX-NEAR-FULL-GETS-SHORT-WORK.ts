import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { PassThrough } from 'node:stream';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { join } from 'node:path';
import { runCodexExec } from '../../../agent-mission/codex-exec.js';
import { codexAccountLine, watchCodexLine, type LineWatch } from '../../../agent-mission/codex-line-stop.js';
import { whoGets } from './GOAL-CODEX-NEAR-FULL-GETS-SHORT-WORK-PROOF.js';
import type { SimWorldScenario } from '../types.js';

const id = 'PROMISE-KEPT-CODEX-NEAR-FULL-GETS-SHORT-WORK';
const sessionId = 'scene-near-full';

function session(home: string, usedPercent: number): string {
  const file = join(home, 'sessions', '2026', `${sessionId}.jsonl`);
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, `${JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', rate_limits: { primary: { used_percent: usedPercent }, secondary: null } } })}\n`);
  return file;
}

function stoppedSurface(surface: string, usedPercent: number, line: number): { surface: string; stopped: boolean; reason: string | null } {
  const home = mkdtempSync(join('/tmp', 'codex-near-full-scene-'));
  try {
    session(home, usedPercent);
    let stopped = false;
    const watcher: LineWatch = watchCodexLine('team', home, line, null, () => { stopped = true; });
    watcher.line(JSON.stringify({ type: 'thread.started', thread_id: sessionId }));
    watcher.line(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: `${surface} step` } }));
    return { surface, stopped, reason: watcher.hit?.message ?? null };
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

function fakeCodexProcess() {
  const child = new EventEmitter() as ChildProcessWithoutNullStreams;
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  Object.assign(child, { stdin, stdout, stderr, kill: () => { child.emit('close', null); return true; } });
  return { child, stdin, stdout, stderr, spawn: () => child };
}

async function codexExecStoppedAtLine(usedPercent: number): Promise<{ reason: string; result: string | null }> {
  const home = mkdtempSync(join('/tmp', 'codex-near-full-exec-'));
  try {
    session(home, usedPercent);
    const fake = fakeCodexProcess();
    const running = runCodexExec({ cwd: home, prompt: 'scene stop check', env: { HOME: home, CODEX_HOME: home, ELANOUS_CODEX_ACCOUNT: 'team', NODE_ENV: 'test' }, spawn: fake.spawn });
    fake.stdout.write(`{"type":"thread.started","thread_id":"${sessionId}"}\n`);
    fake.stdout.write('{"type":"item.completed","item":{"type":"agent_message","text":"paid work must not continue"}}\n');
    const result = await running;
    fake.child.stdin.destroy();
    fake.child.stdout.destroy();
    fake.child.stderr.destroy();
    return { reason: result.reason, result: result.result };
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'A near-full Codex account takes short work but stops every running surface at its line',
  brainPath: { door: 'real', network: 'scripted', provider: 'scripted' },
  async run({ recorder }) {
    const longJobs = {
      mission: whoGets('implement', { team: 91, third: 82 }),
      hand: whoGets('hand-hard', { team: 91, third: 82 }),
      fleetBody: whoGets('implement', { team: 91, third: 82 }),
      below: whoGets('implement', { team: 89, third: 82 }),
      everyone: whoGets('implement', { team: 91, third: 93 }),
      pastTheStop: whoGets('implement', { team: 96, third: 97 }),
      unread: whoGets('implement', { team: null, third: 82 }),
      moved: whoGets('implement', { team: 91, third: 82 }, 92),
    };
    const shortJobs = {
      review: whoGets('review', { team: 94, third: 82 }),
      relay: whoGets('relay', { team: 94, third: 82 }),
    };
    const universe = {
      mission: whoGets('implement', { team: 91, third: 82, default: 20 }),
      review: whoGets('review', { team: 91, third: 82, default: 20 }),
      relay: whoGets('relay', { team: 91, third: 82, default: 20 }),
    };
    const selected = { longJobs, shortJobs, universe };
    const stopLine = codexAccountLine('team');
    const stopped = stopLine === null ? [] : [
      stoppedSurface('relay-codex-turn', stopLine, stopLine),
      stoppedSurface('terminal-hand', stopLine, stopLine),
      stoppedSurface('codex-exec', stopLine, stopLine),
    ];
    const exec = await codexExecStoppedAtLine(stopLine ?? 0);
    const brokenRule = stopLine === null ? false : !stoppedSurface('negative-control', stopLine, stopLine + 1).stopped;
    recorder.event('codex.near-full.short-work', { selected, stopLine, stopped, exec, brokenRule });
    const want = {
      longJobs: { mission: 'third', hand: 'third', fleetBody: 'third', below: 'team', everyone: 'team', pastTheStop: 'nobody', unread: 'team', moved: 'team' },
      shortJobs: { review: 'team', relay: 'team' },
      universe: { mission: 'third', review: 'team', relay: 'team' },
      stop: { surfaces: ['relay-codex-turn', 'terminal-hand', 'codex-exec'], reason: 'account-at-line', exec: 'account-at-line' },
    };
    const observed = {
      longJobs, shortJobs, universe,
      stop: { surfaces: stopped.filter(row => row.stopped).map(row => row.surface), reason: stopped.every(row => row.reason?.startsWith('account-at-line')) ? 'account-at-line' : null, exec: exec.reason },
    };
    return JSON.stringify(observed) === JSON.stringify(want)
      ? { ok: true }
      : { ok: false, reason: 'near-full policy or a running Codex surface did not stop at the account line', diff: JSON.stringify({ observed, want }) };
  },
}];
