// HQ-ACP-RELAY — `eln brain relay serve|status|try|close`. 🔗 내부 문서 `WORKER-UNIFY` §20.
//   serve   (HQ)       hold the relayed sessions · tailnet only · bearer = the `brain-relay` secret
//   status  (anywhere) slots per backend on the relay (ELANOUS_BRAIN_RELAY_URL)
//   try     (spot)     one tool-using turn through the relay: the brain is HQ's, the RunShell tool runs on THIS host in --cwd —
//                      the live proof of «brain home, hands here» (prints where the tool ran and the brain's answer)
//   close   (spot)     end this capsule's parked turns on HQ now
import type { ShellAdapterDeps } from '../../platform/default-shell.js';
import { scriptInvocation } from '../../plugin-hooks/shell-hook.js';
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import type { Command } from 'commander';
import type { LLMMessage, LLMStreamEvent } from '../types.js';
import type { LLMToolSpec } from '../tool-spec.js';
import { NoProgressGuard } from '../../worker/no-progress-guard.js';

const RUN_SHELL: LLMToolSpec = {
  name: 'RunShell',
  description: 'Run one shell command in the working checkout of this machine and return its output.',
  parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] },
};

// RELAY-MISSION-NO-COMMIT-NUDGE (12-21 01:5x: relay missions a0e69f9b · 44201a3b ran 13–33 RunShell turns, then ended on a turn that
// wrote the code as prose — the only edit tool was one shell command, so a whole file meant one giant heredoc). A local codex mission
// edits with apply_patch; a relay mission gets the same contract: file write and exact-replace edits that run HERE, in the checkout.
const WRITE_FILE: LLMToolSpec = {
  name: 'WriteFile',
  description: 'Create or overwrite one file in the working checkout of this machine (path relative to the checkout).',
  parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] },
};
const EDIT_FILE: LLMToolSpec = {
  name: 'EditFile',
  description: 'Replace one exact, unique text span in a file of the working checkout of this machine (path relative to the checkout).',
  parameters: { type: 'object', properties: { path: { type: 'string' }, old_text: { type: 'string' }, new_text: { type: 'string' } }, required: ['path', 'old_text', 'new_text'] },
};
export const RELAY_MISSION_TOOLS: readonly LLMToolSpec[] = [RUN_SHELL, WRITE_FILE, EDIT_FILE];

/** The mission tools; RunShell takes a time of its own when this host allows one. */
function relayMissionTools(maxCommandSec?: number): LLMToolSpec[] {
  if (!maxCommandSec) return [...RELAY_MISSION_TOOLS];
  const shell: LLMToolSpec = { ...RUN_SHELL, parameters: { type: 'object', required: ['command'], properties: { command: { type: 'string' },
    timeout_sec: { type: 'number', description: `Seconds this command may run, up to ${maxCommandSec}. Set it for long tests and builds.` } } } };
  return RELAY_MISSION_TOOLS.map(tool => tool === RUN_SHELL ? shell : tool);
}

/** A WriteFile / EditFile call, run in `cwd`. The target stays inside the checkout (no absolute path · no `..` · no symlink out). */
export function runFileTool(name: 'WriteFile' | 'EditFile', args: Record<string, unknown>, cwd: string): { exit: number; out: string } {
  const path = typeof args.path === 'string' ? args.path : '';
  if (!path || isAbsolute(path)) return { exit: 2, out: `${name}: path must be relative to the checkout` };
  const root = realpathSync(cwd);
  const target = resolve(root, path);
  const within = (p: string, self: boolean) => { const r = relative(root, p); return (self && r === '') || (r !== '' && !r.startsWith('..') && !isAbsolute(r)); };
  if (!within(target, false)) return { exit: 2, out: `${name}: ${path} is outside the checkout` };
  try {
    let base = dirname(target);
    while (!existsSync(base)) base = dirname(base);
    if (!within(realpathSync(base), true)) return { exit: 2, out: `${name}: ${path} leaves the checkout through a link` };
    mkdirSync(dirname(target), { recursive: true });
    let link = false;
    try { link = lstatSync(target).isSymbolicLink(); } catch { /* a new file */ }
    if (!within(realpathSync(dirname(target)), true) || (link && !within(realpathSync(target), false))) {
      return { exit: 2, out: `${name}: ${path} leaves the checkout through a link` };
    }
    if (name === 'WriteFile') {
      if (typeof args.content !== 'string') return { exit: 2, out: 'WriteFile: content must be a string' };
      writeFileSync(target, args.content);
      return { exit: 0, out: `wrote ${path} (${Buffer.byteLength(args.content)} bytes)` };
    }
    const from = typeof args.old_text === 'string' ? args.old_text : '';
    const to = typeof args.new_text === 'string' ? args.new_text : null;
    if (!from || to === null) return { exit: 2, out: 'EditFile: old_text (non-empty) and new_text are required' };
    const text = readFileSync(target, 'utf8');
    const at = text.indexOf(from);
    if (at < 0) return { exit: 1, out: `EditFile: old_text not found in ${path}` };
    if (text.indexOf(from, at + 1) >= 0) return { exit: 1, out: `EditFile: old_text occurs more than once in ${path} — include more context` };
    writeFileSync(target, text.slice(0, at) + to + text.slice(at + from.length));
    return { exit: 0, out: `edited ${path}` };
  } catch (e) {
    return { exit: 1, out: `${name}: ${String((e as Error)?.message ?? e).split('\n')[0]}` };
  }
}

export interface RelayTerminationDiagnostic {
  kind: 'tool-exhaustion' | 'no-work-text' | 'no-progress';
  turns: number;
  toolCalls: number;
  recentTools: { type: string; exit: number | null }[];
}

export interface TryResult { ok: boolean; turns: number; toolRuns: { command: string; host: string; cwd: string; exit: number | null; out: string }[]; answer: string; provider: string | null; ms: number; error?: string; termination?: RelayTerminationDiagnostic }

/** One tool loop through a provider: every RunShell call executes here, in `cwd`. Pure over the provider and the runner. */
export async function relayTryLoop(provider: { streamChat?: (m: LLMMessage[], o?: Record<string, unknown>) => AsyncGenerator<LLMStreamEvent> }, prompt: string, cwd: string,
  run: (command: string, cwd: string, timeoutSec?: number) => { exit: number | null; out: string } | Promise<{ exit: number | null; out: string }> = (command, dir) => runHere(command, dir), maxTurns = 6, sessionId = `relay-try-${process.pid}`, requireFirstTool = false,
  mission?: {
    /** offer WriteFile / EditFile next to RunShell (the relay mission's edit contract) */
    fileTools?: boolean;
    /** the most seconds one command may ask for (RunShell `timeout_sec`) */
    maxCommandSec?: number;
    onTurn(): void;
    onText(answer: string, canContinue: boolean): { prompt?: string; error?: string; blocked?: boolean } | Promise<{ prompt?: string; error?: string; blocked?: boolean }> ;
  }): Promise<TryResult> {
  const started = Date.now();
  const messages: LLMMessage[] = [{ role: 'user', content: prompt }];
  const toolRuns: TryResult['toolRuns'] = [];
  const progress = new NoProgressGuard(sessionId);
  const recentTools: RelayTerminationDiagnostic['recentTools'] = [];
  let toolCalls = 0;
  const recordTool = (name: string, exit: number | null): void => {
    toolCalls++;
    const type = /^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/.test(name) ? name : '<redacted>';
    recentTools.push({ type, exit });
    if (recentTools.length > 5) recentTools.shift();
  };
  let resolved: string | null = null;
  /** the brain of every turn — the proof needs ALL of them on the relay, not only the last */
  const brains: (string | null)[] = [];
  for (let turn = 1; turn <= maxTurns; turn++) {
    mission?.onTurn();
    resolved = null;
    const calls: { id: string; name: string; args: Record<string, unknown> }[] = [];
    let text = '';
    for await (const e of provider.streamChat!(messages, { tools: mission?.fileTools ? relayMissionTools(mission.maxCommandSec) : [RUN_SHELL], ...(requireFirstTool && turn === 1 ? { toolChoice: 'required' } : {}), sessionId, onResolvedProvider: (p: string, m: string) => { resolved = `${p} ${m}`; } })) {
      if (e.type === 'text') text += e.delta;
      if (e.type === 'tool_call') calls.push({ id: e.id, name: e.name, args: e.args });
    }
    brains.push(resolved);
    if (!calls.length) {
      // the proof is «HQ's session thought every turn, a tool ran HERE»: any turn on a fallback brain, or no local tool run, is not it
      const off = brains.find(b => !(typeof b === 'string' && b.startsWith('acp:hq ')));
      const decision = off === undefined ? await mission?.onText(text.trim(), turn < maxTurns) : undefined;
      if (decision?.prompt) {
        messages.push({ role: 'assistant', content: text }, { role: 'user', content: decision.prompt });
        continue;
      }
      const error = off !== undefined ? `a turn's brain was ${off ?? 'unknown'} (not the HQ relay)` :
        decision?.error ?? (!decision?.blocked && toolRuns.length === 0 ? 'no tool ran on this host' : undefined);
      const termination = error === 'max turns' ? {
        kind: 'no-work-text' as const,
        turns: turn,
        toolCalls,
        recentTools: recentTools.slice(),
      } : undefined;
      return { ok: !error, turns: turn, toolRuns, answer: text.trim(), provider: resolved, ms: Date.now() - started, ...(error ? { error } : {}), ...(termination ? { termination } : {}) };
    }
    messages.push({ role: 'assistant', content: [...(text ? [{ type: 'text' as const, text }] : []), ...calls.map(c => ({ type: 'tool_use' as const, id: c.id, name: c.name, input: c.args }))] });
    const results = [];
    for (const c of calls) {
      const file = mission?.fileTools ? /(WriteFile|EditFile)$/.exec(c.name)?.[1] as 'WriteFile' | 'EditFile' | undefined : undefined;
      if (file) {
        const got = await progress.run(file, c.args, () => runFileTool(file, c.args, cwd)), r = typeof got === 'string' ? { exit: 1, out: got } : got;
        recordTool(file, r.exit);
        toolRuns.push({ command: `${file} ${typeof c.args.path === 'string' ? c.args.path : ''}`, host: hostname().split('.')[0]!, cwd, exit: r.exit, out: r.out.slice(0, 400) });
        results.push({ type: 'tool_result' as const, tool_use_id: c.id, content: r.out, isError: r.exit !== 0 });
        continue;
      }
      const command = typeof c.args.command === 'string' ? c.args.command : '';
      if (!/RunShell$/.test(c.name) || !command) {
        recordTool(c.name, 1);
        results.push({ type: 'tool_result' as const, tool_use_id: c.id, content: `unknown tool ${c.name}`, isError: true });
        continue;
      }
      const asked = c.args.timeout_sec;
      const got = await progress.run('RunShell', command, () => run(command, cwd, typeof asked === 'number' && Number.isFinite(asked) && asked > 0 ? asked : undefined));
      const r = typeof got === 'string' ? { exit: 1, out: got } : got;
      recordTool(c.name, r.exit);
      toolRuns.push({ command, host: hostname().split('.')[0]!, cwd, exit: r.exit, out: r.out.slice(0, 400) });
      results.push({ type: 'tool_result' as const, tool_use_id: c.id, content: r.out.slice(0, 8000) || `(exit ${r.exit})`, isError: r.exit !== 0 });
    }
    if (progress.stopped) return { ok: false, turns: turn, toolRuns, answer: text.trim(), provider: resolved, ms: Date.now() - started, error: progress.stopped,
      termination: { kind: 'no-progress', turns: turn, toolCalls, recentTools: recentTools.slice() } };
    messages.push({ role: 'user', content: results });
  }
  return {
    ok: false,
    turns: maxTurns,
    toolRuns,
    answer: '',
    provider: resolved,
    ms: Date.now() - started,
    error: 'max turns',
    termination: { kind: 'tool-exhaustion', turns: maxTurns, toolCalls, recentTools: recentTools.slice() },
  };
}

export function runHere(command: string, cwd: string, deps: ShellAdapterDeps & { spawnSync?: typeof spawnSync } = {}): { exit: number | null; out: string } {
  const shell = scriptInvocation(command, deps, 'sh');
  if (!shell.found) return { exit: 127, out: shell.error };
  const r = (deps.spawnSync ?? spawnSync)(shell.path, shell.args, { cwd, encoding: 'utf8', timeout: 60_000, maxBuffer: 4 * 1024 * 1024 });
  return { exit: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

export function registerBrainRelayCommands(brain: Command): void {
  const relay = brain.command('relay').description('HQ-ACP-RELAY: a spot capsule thinks with HQ\'s subscription session (claude · codex · agy · grok) while its tools run on the spot host');
  relay.command('serve').description('(HQ) hold the relayed sessions — tailnet peers only · bearer = the brain-relay secret · policy = mix.yaml hq_relay')
    .option('--port <n>', 'listen port (default hq_relay.listen_port)').option('--hostname <h>', 'bind address (default: this host\'s tailnet address · never 0.0.0.0)')
    .option('--allow-loopback', 'also answer 127.0.0.1 (sim · local try)')
    .option('--advertise <url>', 'the URL spot capsules are given (default: http://<bind address>:<port> when it is a tailnet address)')
    .option('--gen <n>', 'generation number (launchd overlap)')
    .option('--standby', 'start with main listener OFF and handover listener ON')
    .action(async (o: { port?: string; hostname?: string; allowLoopback?: boolean; advertise?: string; gen?: string; standby?: boolean }) => {
      const { startBrainRelay, relayAuditPath } = await import('./serve.js');
      const s = await startBrainRelay({
        ...(o.port ? { port: Number(o.port) } : {}),
        ...(o.hostname ? { hostname: o.hostname } : {}),
        allowLoopback: o.allowLoopback === true,
        ...(o.advertise ? { advertise: o.advertise } : {}),
        ...(o.gen !== undefined ? { gen: Number(o.gen) } : {}),
        ...(o.standby ? { standby: true } : {}),
      });
      if (s.superseded) return;
      const p = s.policy();
      console.log(`brain relay listening ${s.url} (handover ${s.handoverUrl} · g${s.gen}) · backends ${p.order.map(id => `${id}(${p.backends[id]!.maxSessions}${p.backends[id]!.enabled ? '' : ' off'})`).join(' ')} · audit ${relayAuditPath()}`);
      await Promise.race([
        new Promise<void>((resolve) => { process.once('SIGINT', resolve); process.once('SIGTERM', resolve); }),
        s.exited,
      ]);
      s.stop();
    });
  relay.command('status').description('slots per backend on the relay (ELANOUS_BRAIN_RELAY_URL)').option('--json')
    .action(async (o: { json?: boolean }) => {
      // SPOT-RELAY-KIT: the env pin, else the kit's <state>/brain-relay/url — and the missing half is named (the readiness fact reads it)
      const { relayUrlHere } = await import('./serve-facts.js');
      const url = relayUrlHere();
      const { keyFromCacheOrEnv } = await import('../../config.js');
      const token = keyFromCacheOrEnv('ELANOUS_BRAIN_RELAY_TOKEN');
      if (!url) { console.error('relay: missing-url (no ELANOUS_BRAIN_RELAY_URL · no <state>/brain-relay/url)'); process.exitCode = 2; return; }
      if (!token) { console.error('relay: no-token (eln secret lease brain-relay)'); process.exitCode = 3; return; }
      const r = await fetch(new URL('/v1/brain/relay/status', url), { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(8000) }).catch((e: unknown) => e as Error);
      if (r instanceof Error || !r.ok) { console.error(`relay status: ${r instanceof Error ? r.message : `HTTP ${r.status}`}`); process.exitCode = 1; return; }
      const body = await r.json() as { version?: string; buildId?: string; startedAt?: string; enabled: boolean; order: string[]; slots: { accountBan?: string; accountException?: string; backend: string; running: number; max: number; queued: number; coolingDownSec: number }[]; generations?: { pid: number; gen: number; buildId: string; mainListening: boolean; running: number; parked: number; startedAt: string }[] };
      if (o.json) { console.log(JSON.stringify(body)); return; }
      console.log(`relay ${body.enabled ? 'on' : 'OFF'} · ${body.version ?? '?'} (${body.buildId ?? '?'}) since ${body.startedAt ?? '?'} · order ${body.order.join(' → ')}`);
      for (const s of body.slots) console.log(`  ${s.backend.padEnd(8)} ${s.running}/${s.max} running · ${s.queued} queued${s.coolingDownSec ? ` · cooling ${s.coolingDownSec}s` : ''}${s.accountBan ? ` · account-banned · ${s.accountBan}` : ''}${s.accountException ? ` · exception · ${s.accountException}` : ''}`);
      if (body.generations?.length) {
        for (const g of body.generations) console.log(`  g${g.gen} pid ${g.pid} · ${g.mainListening ? 'current' : 'draining'} · ${g.running} running · ${g.parked} parked · ${g.buildId}`);
      }
    });
  relay.command('set-url <url>').description('(spot kit) write <state>/brain-relay/url — the URL only; the token stays the brain-relay lease')
    .action(async (url: string) => {
      const { writeKitRelayUrl } = await import('./serve-facts.js');
      if (!writeKitRelayUrl(url)) { console.error('relay: not an http(s) URL'); process.exitCode = 2; return; }
      console.log('relay url written');
    });
  relay.command('try <backend>').description('(spot) one tool-using turn: brain = HQ\'s <backend> session, RunShell runs here in --cwd')
    .option('--cwd <dir>', 'the checkout the tool runs in', process.cwd())
    .option('--prompt <text>', 'the task', 'Use the RunShell tool once to run `hostname && pwd && git rev-parse --short HEAD`, then answer with one line: the host name and directory it printed.')
    .option('--json')
    .action(async (backend: string, o: { cwd: string; prompt: string; json?: boolean }) => {
      const { makeHqRelayProvider } = await import('./client.js');
      const r = await relayTryLoop(makeHqRelayProvider(backend) as never, o.prompt, o.cwd).catch((e: unknown) => ({ ok: false, turns: 0, toolRuns: [], answer: '', provider: null, ms: 0, error: String((e as Error)?.message ?? e) }) as TryResult);
      if (o.json) console.log(JSON.stringify({ backend, ...r }));
      else {
        for (const t of r.toolRuns) console.log(`tool ran on ${t.host} in ${t.cwd} · exit ${t.exit} · ${t.command}\n  ${t.out.trim().split('\n').join('\n  ')}`);
        console.log(`${r.ok ? 'ok' : 'FAIL'} · brain ${r.provider ?? '?'} · ${r.turns} turn(s) · ${r.ms} ms${r.error ? ` · ${r.error}` : ''}\n${r.answer}`);
      }
      if (!r.ok) process.exitCode = 1;
    });
  relay.command('usage').description('(HQ) what the relay served: per backend turns · refusals · tools · tokens · capsules · p50 (audit rows)')
    .option('--hours <n>', 'window', '24').option('--json')
    .action(async (o: { hours: string; json?: boolean }) => {
      const { relayAuditPath } = await import('./serve.js');
      const u = await import('./usage.js');
      const hours = Number(o.hours) > 0 ? Number(o.hours) : 24;
      const path = relayAuditPath();
      const rows = u.readRelayAudit(path);
      if (rows === null && !o.json) {
        console.log(`no relay audit on this host (${path})`);
        return;
      }
      const sum = u.summarizeRelayAudit(rows ?? [], Date.now() - hours * 3_600_000);
      if (o.json) { console.log(JSON.stringify(sum)); return; }
      const lines = u.relayUsageLines(sum, `${hours}h`);
      console.log(lines.length ? lines.join('\n') : `no relayed turns in the last ${hours}h`);
    });
  relay.command('paid-usage <batch>').description('(HQ) paid batch spending, holds and remaining dollars')
    .option('--json')
    .action(async (batch: string, o: { json?: boolean }) => {
      const { relayAuditPath } = await import('./serve.js');
      const path = join(dirname(relayAuditPath()), 'paid.sqlite');
      if (!existsSync(path)) { console.error('No paid batch book on this host.'); process.exitCode = 1; return; }
      const { Database } = await import('bun:sqlite');
      const db = new Database(path, { readonly: true });
      try {
        const row = db.query(`SELECT b.limit_usd AS budget, b.stopped,
          COALESCE(SUM(CASE WHEN t.state = 'unknown' THEN t.held ELSE t.cost END), 0) AS spent,
          COALESCE(SUM(CASE WHEN t.state = 'held' THEN t.held ELSE 0 END), 0) AS held
          FROM paid_batches b LEFT JOIN paid_turns t ON b.id = t.batch WHERE b.id = ? GROUP BY b.id`).get(batch) as { budget: number; spent: number; held: number; stopped: string | null } | null;
        if (!row) { console.error('No such paid batch.'); process.exitCode = 1; return; }
        const u = { batch, spent: row.spent / 1_000_000, held: row.held / 1_000_000,
          left: Math.max(0, row.budget - row.spent - row.held) / 1_000_000, stopped: row.stopped };
        console.log(o.json ? JSON.stringify(u) : `${batch}: spent $${u.spent} · held $${u.held} · left $${u.left}${u.stopped ? ` · ${u.stopped}` : ''}`);
      } finally { db.close(); }
    });
  relay.command('install').description('(HQ) run the relay as a resident launchd agent (KeepAlive) — the guardian baseline calls it on HQ with --hq')
    .option('--drain', 'wait for running answers to end (up to drain_ms) before replacing the relay')
    .option('--first-cut', 'explicitly migrate the legacy relay, cutting answers still running after the drain window')
    .option('--background', 'start the swap in a process of its own and return at once')
    .option('--previous', 'run the relay from the previous installed versions dir without rolling back HQ')
    .option('--state-dir <dir>', 'the state dir the relay serves under (default: this process\'s)')
    .option('--hq', 'serve under the HQ state (~/.elanous-hqstate — where the HQ services and the fleet conductor run)')
    .action(async (o: { stateDir?: string; hq?: boolean; drain?: boolean; firstCut?: boolean; background?: boolean; previous?: boolean }) => {
      const { installInBackground, installRelayAgent } = await import('./install.js');
      const { elanousStateDir } = await import('../../instance/cli-bin.js');
      const { homedir } = await import('node:os');
      const stateDir = o.stateDir ?? (o.hq ? `${homedir()}/.elanous-hqstate` : elanousStateDir());
      const r = o.background
        ? installInBackground([process.execPath, process.argv[1]!, ...process.argv.slice(2).filter(a => a !== '--background')])
        : await installRelayAgent({ stateDir, drain: o.drain === true, firstCut: o.firstCut === true, previous: o.previous === true });
      (r.ok ? console.log : console.error)(r.detail);
      if (!r.ok) process.exitCode = 1;
    });
  relay.command('uninstall').description('(HQ) stop and remove the resident relay agent').action(async () => {
    const { uninstallRelayAgent } = await import('./install.js');
    const r = uninstallRelayAgent();
    (r.ok ? console.log : console.error)(r.detail);
    if (!r.ok) process.exitCode = 1;
  });
  relay.command('resident').description('(HQ) is the relay agent loaded in launchd now (and serving the expected state) — prints resident=yes|no (the guardian baseline senses it with --hq)')
    .option('--state-dir <dir>', 'the state dir the agent must serve')
    .option('--hq', 'the agent must serve the HQ state (~/.elanous-hqstate) — what `install --hq` writes')
    .action(async (o: { stateDir?: string; hq?: boolean }) => {
      const { relayBaseline } = await import('./install.js');
      const { homedir } = await import('node:os');
      const r = relayBaseline({}, homedir(), o.stateDir ?? (o.hq ? `${homedir()}/.elanous-hqstate` : undefined));
      console.log(`resident=${r.resident ? 'yes' : 'no'} · ${r.detail}`);
    });
  relay.command('close').description('(spot) end a capsule\'s parked turns on HQ now — name the capsule its turns used')
    .requiredOption('--capsule <id>', 'the capsule id the turns used (ELANOUS_BRAIN_RELAY_CAPSULE of that process)')
    .option('--session <id>', 'the conversation sessionId those turns carried (omit for turns without one)')
    .action(async (o: { capsule: string; session?: string }) => {
      const { closeHqRelaySession } = await import('./client.js');
      const n = await closeHqRelaySession({ capsuleBase: () => o.capsule }, o.session);
      if (n === null) { console.error('not sent (no relay configured or unreachable)'); process.exitCode = 1; return; }
      console.log(`HQ ended ${n} parked turn(s) of ${o.capsule}${o.session ? ` · session ${o.session}` : ''}`);
    });
}
