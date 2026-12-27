// Ask each candidate's own HQ observation; an error, never, or malformed generation is not evidence.
import { hostname } from 'node:os';
import { defaultSshRunner, type SshRunner } from './lease.js';

/** Part of the readiness probe: HQ tells a worker its generation over the connection HQ already has (a rented worker cannot reach the arbiter).
 *  A higher number on the worker stays, and the worker says the number it holds; 0 = never seen. `generation` null = only read · `file` = its place under the home. */
export function seenGenerationScript(generation: number | null, file: string): string {
  const n = generation !== null && Number.isSafeInteger(generation) && generation > 0 ? generation : 0;
  return `(
  umask 077; f="$HOME"/${JSON.stringify(file)}
  num() { g=$(head -n 1 "$f" 2>/dev/null); case "$g" in ''|*[!0-9]*) g=0;; esac; }
  num
  if [ ${n} -gt "$g" ]; then
    mkdir -p "$(dirname "$f")"
    if [ ! -e "$f" ]; then (set -C; echo ${n} > "$f") 2>/dev/null
    elif mkdir "$f.lock" 2>/dev/null; then
      num; if [ ${n} -gt "$g" ]; then echo ${n} > "$f.$$.tmp" && mv -f "$f.$$.tmp" "$f"; fi
      rmdir "$f.lock"
    fi
    num
  fi
  echo "hq_generation=$g"
)`;
}

export function hostSeenGeneration(host: string, run: SshRunner = defaultSshRunner): number | null {
  try {
    if (host.split('.')[0]?.toLowerCase() === hostname().split('.')[0]?.toLowerCase()) {
      const { hqSeen } = require('./hq.js') as typeof import('./hq.js');
      return hqSeen().generation;
    }
    const r = run(host, 'bash -lc "eln hq seen --json"');
    if (r.status !== 0) return null;
    const value: unknown = JSON.parse(r.stdout);
    if (!value || typeof value !== 'object') return null;
    const { seen, generation } = value as { seen?: unknown; generation?: unknown };
    return seen === true && typeof generation === 'number' && Number.isSafeInteger(generation) && generation > 0 ? generation : null;
  } catch { return null; }
}
