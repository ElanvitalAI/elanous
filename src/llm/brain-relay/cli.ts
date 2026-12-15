// HQ-ACP-RELAY — `eln brain relay serve|status|try|close`. 🔗 내부 문서 `WORKER-UNIFY` §20.
//   serve   (HQ)       hold the relayed sessions · tailnet only · bearer = the `brain-relay` secret
//   status  (anywhere) slots per backend on the relay (ELANOUS_BRAIN_RELAY_URL)
//   try     (spot)     one tool-using turn through the relay: the brain is HQ's, the RunShell tool runs on THIS host in --cwd —
//                      the live proof of «brain home, hands here» (prints where the tool ran and the brain's answer)
//   close   (spot)     end this capsule's parked turns on HQ now
import type { ShellAdapterDeps } from '../../platform/default-shell.js';
import { scriptInvocation } from '../../plugin-hooks/shell-hook.js';
import { spawnSync } from 'node:child_process';
import { hostname } from 'node:os';
import type { Command } from 'commander';
import type { LLMMessage, LLMStreamEvent } from '../types.js';
import type { LLMToolSpec } from '../tool-spec.js';

const RUN_SHELL: LLMToolSpec = {
  name: 'RunShell',
  description: 'Run one shell command in the working checkout of this machine and return its output.',
  parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] },
};

export interface TryResult { ok: boolean; turns: number; toolRuns: { command: string; host: string; cwd: string; exit: number | null; out: string }[]; answer: string; provider: string | null; ms: number; error?: string }

/** One tool loop through a provider: every RunShell call executes here, in `cwd`. Pure over the provider and the runner. */
export async function relayTryLoop(provider: { streamChat?: (m: LLMMessage[], o?: Record<string, unknown>) => AsyncGenerator<LLMStreamEvent> }, prompt: string, cwd: string,
  run: (command: string, cwd: string) => { exit: number | null; out: string } | Promise<{ exit: number | null; out: string }> = runHere, maxTurns = 6, sessionId = `relay-try-${process.pid}`, requireFirstTool = false): Promise<TryResult> {
  const started = Date.now();
  const messages: LLMMessage[] = [{ role: 'user', content: prompt }];
  const toolRuns: TryResult['toolRuns'] = [];
  let resolved: string | null = null;
  /** the brain of every turn — the proof needs ALL of them on the relay, not only the last */
  const brains: (string | null)[] = [];
  for (let turn = 1; turn <= maxTurns; turn++) {
    resolved = null;
    const calls: { id: string; name: string; args: Record<string, unknown> }[] = [];
    let text = '';
    for await (const e of provider.streamChat!(messages, { tools: [RUN_SHELL], ...(requireFirstTool && turn === 1 ? { toolChoice: 'required' } : {}), sessionId, onResolvedProvider: (p: string, m: string) => { resolved = `${p} ${m}`; } })) {
      if (e.type === 'text') text += e.delta;
      if (e.type === 'tool_call') calls.push({ id: e.id, name: e.name, args: e.args });
    }
    brains.push(resolved);
    if (!calls.length) {
      // the proof is «HQ's session thought every turn, a tool ran HERE»: any turn on a fallback brain, or no local tool run, is not it
      const off = brains.find(b => !(typeof b === 'string' && b.startsWith('acp:hq ')));
      const error = off !== undefined ? `a turn's brain was ${off ?? 'unknown'} (not the HQ relay)` : toolRuns.length === 0 ? 'no tool ran on this host' : undefined;
      return { ok: !error, turns: turn, toolRuns, answer: text.trim(), provider: resolved, ms: Date.now() - started, ...(error ? { error } : {}) };
    }
    messages.push({ role: 'assistant', content: [...(text ? [{ type: 'text' as const, text }] : []), ...calls.map(c => ({ type: 'tool_use' as const, id: c.id, name: c.name, input: c.args }))] });
    const results = [];
    for (const c of calls) {
      const command = typeof c.args.command === 'string' ? c.args.command : '';
      if (!/RunShell$/.test(c.name) || !command) {
        results.push({ type: 'tool_result' as const, tool_use_id: c.id, content: `unknown tool ${c.name}`, isError: true });
        continue;
      }
      const r = await run(command, cwd);
      toolRuns.push({ command, host: hostname().split('.')[0]!, cwd, exit: r.exit, out: r.out.slice(0, 400) });
      results.push({ type: 'tool_result' as const, tool_use_id: c.id, content: r.out.slice(0, 8000) || `(exit ${r.exit})`, isError: r.exit !== 0 });
    }
    messages.push({ role: 'user', content: results });
  }
  return { ok: false, turns: maxTurns, toolRuns, answer: '', provider: resolved, ms: Date.now() - started, error: 'max turns' };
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
    .action(async (o: { port?: string; hostname?: string; allowLoopback?: boolean; advertise?: string }) => {
      const { startBrainRelay, relayAuditPath } = await import('./serve.js');
      const s = await startBrainRelay({ ...(o.port ? { port: Number(o.port) } : {}), ...(o.hostname ? { hostname: o.hostname } : {}), allowLoopback: o.allowLoopback === true, ...(o.advertise ? { advertise: o.advertise } : {}) });
      const p = s.policy();
      console.log(`brain relay listening ${s.url} · backends ${p.order.map(id => `${id}(${p.backends[id]!.maxSessions}${p.backends[id]!.enabled ? '' : ' off'})`).join(' ')} · audit ${relayAuditPath()}`);
      await new Promise<void>((resolve) => { process.once('SIGINT', resolve); process.once('SIGTERM', resolve); });
      s.stop();
    });
  relay.command('status').description('slots per backend on the relay (ELANOUS_BRAIN_RELAY_URL)').option('--json')
    .action(async (o: { json?: boolean }) => {
      const url = process.env.ELANOUS_BRAIN_RELAY_URL?.trim();
      const { keyFromCacheOrEnv } = await import('../../config.js');
      const token = keyFromCacheOrEnv('ELANOUS_BRAIN_RELAY_TOKEN');
      if (!url || !token) { console.error('ELANOUS_BRAIN_RELAY_URL and the brain-relay token are needed'); process.exitCode = 2; return; }
      const r = await fetch(new URL('/v1/brain/relay/status', url), { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(8000) }).catch((e: unknown) => e as Error);
      if (r instanceof Error || !r.ok) { console.error(`relay status: ${r instanceof Error ? r.message : `HTTP ${r.status}`}`); process.exitCode = 1; return; }
      const body = await r.json() as { enabled: boolean; order: string[]; slots: { backend: string; running: number; max: number; queued: number; coolingDownSec: number }[] };
      if (o.json) { console.log(JSON.stringify(body)); return; }
      console.log(`relay ${body.enabled ? 'on' : 'OFF'} · order ${body.order.join(' → ')}`);
      for (const s of body.slots) console.log(`  ${s.backend.padEnd(8)} ${s.running}/${s.max} running · ${s.queued} queued${s.coolingDownSec ? ` · cooling ${s.coolingDownSec}s` : ''}`);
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
  relay.command('install').description('(HQ) run the relay as a resident launchd agent (KeepAlive) — the guardian baseline calls it on HQ with --hq')
    .option('--state-dir <dir>', 'the state dir the relay serves under (default: this process\'s)')
    .option('--hq', 'serve under the HQ state (~/.elanous-hqstate — where the HQ services and the fleet conductor run)')
    .action(async (o: { stateDir?: string; hq?: boolean }) => {
      const { installRelayAgent } = await import('./install.js');
      const { elanousStateDir } = await import('../../instance/cli-bin.js');
      const { homedir } = await import('node:os');
      const stateDir = o.stateDir ?? (o.hq ? `${homedir()}/.elanous-hqstate` : elanousStateDir());
      const r = installRelayAgent({ stateDir });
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
      const { relayAgentResident } = await import('./install.js');
      const { homedir } = await import('node:os');
      const r = relayAgentResident({}, homedir(), o.stateDir ?? (o.hq ? `${homedir()}/.elanous-hqstate` : undefined));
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
