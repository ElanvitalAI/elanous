import { remoteHomePath } from './index.js';
import { readFleetBatchExit } from './remote-fleet-batch.js';
import { parseBatchOut } from './index.js';
import { debug } from '../../debug/log.js';

const DIED = 'FLEET_BATCH_DIED', STILL_OPEN = 'FLEET_BATCH_STILL_OPEN';
const SAID_MIN = 5; // not-policy: a batch writes its whole result at once and then only ends; its own program gives up waiting after three minutes.
/** The batch has written its whole result a while ago. Its program may still live: something in it was left open (1 January: three seats for hours). */
export const resultSaid = (out: string): string => `[ "$(tail -n 1 ${out} 2>/dev/null)" = '}' ] && [ -n "$(find ${out} -mmin +${SAID_MIN} 2>/dev/null)" ]`;

/** The harvest read of one batch on its host (FLEET-BATCH-LIVENESS · FLEET-DIED-PRELAUNCH-NO-HOLD). Always exits 0 — a non-zero status
 *  means only that the read itself failed. No batch.pid ⊕ no batch output ⊕ no matching process = the launch never ran → «prelaunch»
 *  (matched by infra_failure.no_hold_patterns: re-placed without holding the host); a dead batch.pid = a run that died (held). */
/** What one read of readBatchScript means (the live port and the sim share it — only the ssh hop differs). */
export function readBatchOutcome(r: { status: number | null; stdout?: string | null; stderr?: string | null; error?: unknown }):
  string | null | { readonly died: string } | { readonly unreachable: string } {
  const out = String(r.stdout ?? '');
  // ssh's own failure (exit 255 · a timeout) = the host did not answer — never «still running»
  if (r.status === 255 || r.error) return { unreachable: String(r.stderr || r.error || 'ssh 255').trim() };
  if (r.status !== 0 || !out.trim()) return null;
  if (out.startsWith(DIED)) return { died: out.slice(DIED.length).trim() || 'batch process gone' };
  if (out.startsWith(STILL_OPEN)) {
    const said = out.slice(out.indexOf('\n') + 1);
    if (!parseBatchOut(said)) return null;
    debug.log('fleet.conductor', 'finished-but-program-lives', { work: out.slice(STILL_OPEN.length, out.indexOf('\n')).trim() });
    return said;
  }
  return readFleetBatchExit(out);
}

export function readBatchScript(work: string, batchId: string): string {
  return `cd ${remoteHomePath(work)} 2>/dev/null || { [ -e ${remoteHomePath(work)} ] || echo '${DIED} prelaunch'; exit 0; }
if [ -f batch.rc ]; then
  printf 'FLEET_BATCH_EXIT %s\n' "$(cat batch.rc)"
  if [ -s batch.out ]; then cat batch.out; else tail -n 1 batch.err 2>/dev/null | tail -c 400; fi
  if [ -s batch.out ]; then case "$(tail -n 1 batch.err 2>/dev/null)" in ELN_BODY_RESOURCE_LIMIT_OR_SIGKILL:*) tail -n 1 batch.err;; esac; fi
elif [ -f batch.pid ] && kill -0 "$(cat batch.pid)" 2>/dev/null && ${resultSaid('batch.out')}; then
  echo '${STILL_OPEN} ${batchId}'; cat batch.out
elif [ -f batch.pid ]; then
  kill -0 "$(cat batch.pid)" 2>/dev/null || { echo '${DIED}'; tail -c 400 batch.err 2>/dev/null; [ -f batch.err ] && printf '\\nlast word %s\\n' "$(date -u -r batch.err +%Y-%m-%dT%H:%M:%SZ)"; true; }
elif [ -s batch.out ]; then cat batch.out
elif ! pgrep -f '[f]leet batch --goals-file .*/${batchId}/goals.json' >/dev/null 2>&1; then
  echo '${DIED} prelaunch'
  tail -c 400 batch.err 2>/dev/null || true
fi
exit 0`;
}
