import { tmpdir } from 'node:os';
import { firstAgyBinCandidate } from '../../acp/agy-bin-policy.js';
import { redactSecretText } from '../../debug/log.js';
import { ACP_LLM_BACKENDS, type AcpLlmBackendId, type SubscriptionWindow } from './backends.js';

/** Subscription windows of one backend, read from the vendor CLI's own status command (`agy -p /usage` · `claude -p /usage` — not a model call).
 *  Read only: polling, forecasting and allocation belong to the guardian (SUB-QUOTA-SENSE). */
export async function readAcpSubscriptionUsage(
  backend: AcpLlmBackendId,
  deps: { run?: (command: string, args: readonly string[]) => Promise<string>; now?: () => Date; timeoutMs?: number; command?: string } = {},
): Promise<{ backend: AcpLlmBackendId; pools: SubscriptionWindow[]; raw: string }> {
  const profile = ACP_LLM_BACKENDS[backend];
  const run = deps.run ?? (async (command: string, args: readonly string[]) => {
    const { execFile } = await import('node:child_process');
    const { agyBackend, claudeBackend } = await import('../../agent-mission/backends.js');
    const env = { ...process.env };
    // Subscription view only: an API key in the env would make the CLI report API billing instead.
    for (const key of [...(agyBackend.scrubEnv ?? []), ...(claudeBackend.scrubEnv ?? [])]) delete env[key];
    return await new Promise<string>((resolve, reject) => {
      execFile(command, [...args], { env, cwd: tmpdir(), timeout: deps.timeoutMs ?? 60_000, killSignal: 'SIGKILL', maxBuffer: 1 << 20 }, (error, stdout) => {
        // A killed (timed-out) probe fails even with partial output — a cut-off table must not read as usage.
        if (error && (!stdout || error.killed || error.signal)) reject(error); else resolve(String(stdout));
      });
    });
  });
  // agy: the vendor build first (a Gatekeeper-held brew copy on PATH would hang the probe — AGY-BIN-GATEKEEPER).
  const command = deps.command ?? (backend === 'agy' ? firstAgyBinCandidate() ?? profile.usage.command : profile.usage.command);
  // Claude's usage command can start interactive sign-in. Its status command is
  // read-only; fail closed when it cannot positively confirm this home's login.
  if (backend === 'claude') {
    let signedIn = false;
    try {
      const status = JSON.parse(await run(command, ['auth', 'status', '--json'])) as { loggedIn?: unknown };
      signedIn = status.loggedIn === true;
    } catch { /* unknown is not signed in */ }
    if (!signedIn) throw new Error('Claude sign-in is not confirmed; connect Claude before reading usage');
  }
  const raw = await run(command, profile.usage.args);
  const pools = profile.usage.parse(raw, (deps.now ?? (() => new Date()))());
  if (pools.length === 0) throw new Error(`${backend} usage returned no recognizable usage windows`);
  return { backend, pools, raw: redactSecretText(raw).slice(0, 4000) };
}
