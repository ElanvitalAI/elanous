import { parseFailures, parseTimedOutFailures } from '../../../scripts/release-loop/gate-diff.js';
import { parseFailureAttempts } from '../../../scripts/review-pregate-parser.js';

/** Recover test identities from the desk's existing unmeasured attempt reason. */
export function timeoutAttemptKeys(why: string): string[] {
  const body = /^infra (?:cheap-check unmeasured|pregate-unmeasured) on [^:]+: (?:ratchet test timed out: )?(.*)$/u.exec(why)?.[1];
  if (!body) return [];
  return [...body.matchAll(/(?:^|, )([^\n]+? > [^\n]+?) \([\d.]+s; limit [\d.]+s\)/gu)]
    .map(m => 'ratchet timeout: ' + m[1]);
}

/** A repeated timeout only counts for the same job and a different server. */
export function twoHostRatchetTimeout(job: { host?: string; stoppedHosts?: Readonly<Record<string, readonly string[]>> }, evidence: readonly string[]): string | undefined {
  if (!job.host) return undefined;
  for (const item of evidence) {
    const name = item.replace(/ \([\d.]+s; limit [\d.]+s\)$/u, '');
    if (name === item) continue;
    const previous = job.stoppedHosts?.['ratchet timeout: ' + name]?.find(host => host !== job.host);
    if (previous) return `ratchet test timed out on two hosts (${previous}, ${job.host}): ${item}`;
  }
  return undefined;
}

/** Attribute timeout evidence to each test independently, including mixed-failure runs. */
export function ratchetTestTimeoutEvidence(raw: string, expected: readonly string[], junit: string): string[] {
  const all = parseFailureAttempts('', undefined, junit);
  const timed = parseFailureAttempts('', 'timeout', junit);
  const eligible = new Set(timed.filter(name => all.filter(id => id === name).length === timed.filter(id => id === name).length));
  const clean = raw.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
  const lines = clean.split(/\r?\n/);
  const evidence = new Map<string, string>();
  let header = '';
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^(?:\.\/)?[^:\r\n]+\.(?:test|spec)\.[cm]?[jt]sx?:\s*$/.test(line)) { header = line; continue; }
    if (!/^\((?:pass|fail|skip|todo)\)\s/.test(line)) continue;
    if (line.startsWith('(fail) ') && header) {
      const name = parseFailureAttempts(header + '\n' + line)[0];
      const ms = /^\s*\^ this test timed out after (\d+(?:\.\d+)?)ms/.exec(lines[i + 1] ?? '')?.[1];
      const duration = /\[([\d.]+)(ms|s)\]\s*$/.exec(line);
      if (name && expected.includes(name) && eligible.has(name)) {
        if (ms && duration) evidence.set(name, `${name} (${Number(duration[1]) / (duration[2] === 'ms' ? 1000 : 1)}s; limit ${Number(ms) / 1000}s)`);
      }
    }
  }
  return [...evidence.values()];
}

/** Only a complete, named Bun run with no assertion evidence can be attributed to timeouts. */
export function ratchetTimeoutEvidence(raw: string, expected?: readonly string[], junit?: string): string[] {
  const clean = raw.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
  const failures = parseFailures(clean, junit), timeouts = parseTimedOutFailures(clean, junit);
  const count = [...clean.matchAll(/^\s*(\d+) fail\s*$/gm)].at(-1);
  if (!failures.length || !count || !/^Ran \d+ tests? across \d+ files?\./m.test(clean) || Number(count[1]) !== failures.length || timeouts.length !== failures.length
      || failures.some((f, i) => f !== timeouts[i])
      || (expected && (expected.length !== failures.length || expected.some(f => !failures.includes(f))))
      || /\bAssertionError\b|^\s*(?:error|Error):|\bexpected\s*:|\breceived\s*:|^[+-]\s*(?:Expected|Received)\b|^\s*[1-9]\d* errors?\s*$/im.test(clean)) return [];
  const lines = clean.split(/\r?\n/), evidence: string[] = [];
  for (const failure of failures) {
    const name = failure.slice(failure.indexOf(' > ') + 3);
    const index = lines.findIndex((line, i) => line.startsWith('(fail) ') && line.slice(7).startsWith(name)
      && /^\s*\^ this test timed out after /.test(lines[i + 1] ?? ''));
    const ms = /after (\d+(?:\.\d+)?)ms/.exec(lines[index + 1] ?? '')?.[1];
    const duration = /\[([\d.]+)(ms|s)\]\s*$/.exec(lines[index] ?? '');
    if (!ms || !duration) return [];
    const seconds = Number(duration[1]) / (duration[2] === 'ms' ? 1000 : 1);
    evidence.push(`${failure} (${seconds}s; limit ${Number(ms) / 1000}s)`);
  }
  return evidence;
}

/** The detached gate runs in a disposable checkout, so ship the canonical parser with it. */
export const RATCHET_TIMEOUT_JS = [parseFailureAttempts, parseFailures, parseTimedOutFailures, ratchetTimeoutEvidence, ratchetTestTimeoutEvidence]
  .map(fn => `const ${fn.name} = ${fn.toString()};`).join('\n');
