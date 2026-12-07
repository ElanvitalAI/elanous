// CLI probes and attempts use the selected host's own subscription and process.
// The pool receives only a readiness verdict and a start-failure classification.
import { spawn } from 'node:child_process';
import { resolveBackend } from '../agent-mission/backends.js';
import { NESTED_AGENT_ENV_BLOCKLIST } from '../agent/nested-agent-env.js';
import { bodySignedOut, loadBodyFallbackPayers } from '../graph-runner/body-handler.js';
import { BODY_NAMES, loadBodyLoginPolicy } from '../kit/body-login/index.js';
import { livePorts, probeOn, probeVerdict } from '../kit/body-login/live.js';
import { buildSshArgs } from '../kit/host-exec/index.js';
import { redactSecretText } from '../debug/secret-redaction.js';
import { CliStartError, HETERO_CLIS, type AttemptContext, type BodyFact, type HeteroCli, type PoolEnvelope, type TaskResult } from './fleet-pool.js';

export interface CliProbeFact {
  readonly cli: HeteroCli;
  readonly payer: string;
  readonly reason?: string;
}

const quote = (s: string): string => "'" + s.replaceAll("'", "'\\''") + "'";
const cliEnvironment = (cli: HeteroCli, additional: readonly string[] = []): string[] =>
  [...new Set([...(resolveBackend(cli).scrubEnv ?? []), ...NESTED_AGENT_ENV_BLOCKLIST, ...additional])];
const envCommand = (unset: readonly string[]): string[] => ['env', ...unset.flatMap((key) => ['-u', key])];

export async function probeCliBodies(host: string, local: boolean): Promise<CliProbeFact[]> {
  const base = loadBodyLoginPolicy();
  const policy = { ...base, localHosts: local ? [host] : [] };
  const bodies = { ...policy.bodies };
  for (const cli of BODY_NAMES) {
    const spec = bodies[cli];
    bodies[cli] = { ...spec, envUnset: cliEnvironment(cli, spec.envUnset) };
  }
  const ports = livePorts({ ...policy, bodies });
  const payers = loadBodyFallbackPayers();
  return Promise.all(HETERO_CLIS.map(async (cli) => {
    const payer = payers[cli];
    if (!payer) throw new Error(`No payer in mix.yaml body_fallback for ${cli}`);
    if (cli === 'codex') {
      // Same vendor status command used by tool-install's authenticated preflight.
      const verdict = probeVerdict({ probeOkPattern: '^Logged in using ChatGPT' },
        await probeOn(policy, host, [...envCommand(cliEnvironment(cli)), 'codex', 'login', 'status'].map(quote).join(' '),
          policy.timeouts.probeSec * 1000));
      return { cli, payer, ...(!verdict.ok ? { reason: 'Codex subscription login could not be verified' } : {}) };
    }
    const launch = await ports.launch(host, cli);
    if (!launch.ok) return { cli, payer, reason: `${launch.kind}: ${redactSecretText(launch.detail)}` };
    const login = await ports.probe(host, cli);
    return { cli, payer, ...(!login.ok ? { reason: `login probe failed: ${redactSecretText(login.detail)}` } : {}) };
  }));
}

export function runCliBody(
  env: PoolEnvelope, body: BodyFact, ctx: AttemptContext,
  commands: Readonly<Record<HeteroCli, readonly string[]>>, local: boolean, heartbeatMs: number,
): Promise<TaskResult> {
  if (!body.cli) return Promise.reject(new CliStartError('Missing CLI'));
  const [bin, ...args] = commands[body.cli];
  if (!bin) return Promise.reject(new CliStartError('Missing CLI command'));
  if (ctx.signal.aborted) return Promise.reject(ctx.signal.reason);
  const policy = loadBodyLoginPolicy();
  const unset = cliEnvironment(body.cli, body.cli === 'codex' ? [] : policy.bodies[body.cli].envUnset);
  const prompt = env.resume ? `Resume from checkpoint ${env.resume.step} (ref ${env.resume.ref ?? 'none'}).\n\n${env.prompt}` : env.prompt;
  const command = [...envCommand(unset), bin, ...args, prompt].map(quote).join(' ');
  const shell = `export PATH="${policy.remotePath}:$PATH"
umask 077
root="\${XDG_STATE_HOME:-$HOME/.local/state}/elanous/fleet-cli"
mkdir -p -- "$root" && cd "$root" || exit 125
work=$(mktemp -d "$(pwd -P)/attempt.XXXXXX") || exit 125
keep=
trap '[ -n "$keep" ] || rm -rf -- "$work"' EXIT
cd "$work" || exit 125
printf '%s\\000' "$work"
${command} & pid=$!
trap 'kill "$pid" 2>/dev/null; wait "$pid"; exit 143' HUP INT TERM
wait "$pid"
status=$?
if [ "$status" -eq 0 ]; then keep=1; fi
exit "$status"`;
  return new Promise((resolve, reject) => {
    const child = local
      ? spawn('/bin/sh', ['-c', shell], { stdio: ['ignore', 'pipe', 'pipe'] })
      : spawn('ssh', buildSshArgs(body.host, shell, policy.timeouts.reachSec), { stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    let stderr = '';
    let spawnError: Error | undefined;
    const abort = () => { child.kill('SIGTERM'); };
    ctx.signal.addEventListener('abort', abort, { once: true });
    // A one-shot timer belongs to this child lease and is cleared on close.
    const renew = () => {
      if (ctx.signal.aborted) return;
      ctx.heartbeat();
      beat = setTimeout(renew, heartbeatMs);
    };
    let beat = setTimeout(renew, heartbeatMs);
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => { output += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk; });
    child.once('error', (error) => { spawnError = error; });
    child.once('close', (code) => {
      clearTimeout(beat);
      ctx.signal.removeEventListener('abort', abort);
      if (ctx.signal.aborted) { reject(ctx.signal.reason); return; }
      const separator = output.indexOf('\0');
      const workspace = separator < 0 ? undefined : output.slice(0, separator);
      if (workspace !== undefined) output = output.slice(separator + 1);
      if (code === 0 && workspace) { resolve({ ok: true, output, workspace }); return; }
      if (code === 0) { reject(new CliStartError('Missing CLI workspace receipt')); return; }
      const reason = redactSecretText(stderr).trim();
      if (spawnError || code === 125 || code === 126 || code === 127 || (!local && code === 255 && !output.trim())
          || (!output.trim() && bodySignedOut({ ended: 'error', text: reason, workTurns: 0 }))) {
        reject(new CliStartError(spawnError ? 'CLI process unavailable' : reason.split('\n')[0] || `CLI unavailable (exit ${code})`));
        return;
      }
      resolve({ ok: false, output: output || reason || `CLI exited ${code}` });
    });
  });
}
