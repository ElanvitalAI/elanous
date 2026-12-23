import { spawn } from 'node:child_process';
import type { LiveBatchRemoteSeams } from './fleet-batch-remote.js';
import { collectChild } from './subagent-overflow-ssh.js';

const STEPS = new Set(['goal-elaborated', 'pipeline-node-entry', 'implemented', 'gated', 'reviewed', 'run-status']);

/** One line from a run ledger: the minute of each step since the start, and the last row with its age when the canary ended. */
export function trailOf(ledger: string, now: number): string {
  let first = 0, last = '';
  const steps: string[] = [];
  for (const line of ledger.split('\n')) {
    let row: { timestamp?: string; event?: string; data?: Record<string, unknown> };
    try { row = JSON.parse(line); } catch { continue; } // the first and the last line may be cut
    const at = Date.parse(row.timestamp ?? '');
    if (!Number.isFinite(at) || !row.event) continue;
    first ||= at;
    const min = (ms: number) => (ms / 60_000).toFixed(1);
    last = `${row.event}, ${min(now - at)} min before the end`;
    if (!STEPS.has(row.event)) continue;
    const { node, passed, verdict, stage, ok } = row.data ?? {};
    const said = node ?? passed ?? verdict ?? stage ?? ok;
    steps.push(`${min(at - first)} ${row.event === 'pipeline-node-entry' ? '' : row.event + ' '}${String(said ?? '')}`.trim());
  }
  return first ? `${steps.slice(-16).join(' > ')} | last: ${last}` : '';
}

/** Where a canary that did not pass was: read from the run ledger on its server, before that server clears it. On 12-23 nine of ten
 *  «not finished after 20 min» had left nothing to read. It never decides the canary: a server that does not answer leaves «unread». */
export async function canaryTrail(host: string, goal: string, seams: LiveBatchRemoteSeams | undefined, timeoutMs = 20_000): Promise<string> {
  const suffix = goal.slice(goal.indexOf('-') + 1);
  if (!/^[a-z0-9][a-z0-9.-]*$/i.test(host) || !/^[a-f0-9]{12}-\d+$/.test(suffix)) return 'unread';
  const script = `cd "\${ELANOUS_CONFIG_DIR:-$HOME/.elanous}/run-ledger" && f=$(ls -t run-*.jsonl | head -60 | xargs grep -l -- ${suffix} | head -1) && [ -n "$f" ] && head -n 1 "$f" && tail -c 250000 "$f"`;
  try {
    const argv = ['-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', host, script];
    const child = seams?.exec ? seams.exec(argv) : spawn('ssh', argv, { stdio: ['pipe', 'pipe', 'pipe'] });
    const r = await collectChild(child, null, { timeoutMs, capBytes: 300_000 });
    return trailOf(r.stdout, Date.now()) || 'unread';
  } catch { return 'unread'; }
}
