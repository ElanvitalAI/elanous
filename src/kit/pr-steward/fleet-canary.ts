import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { withOpsValues } from '../ops-values/reader.js';

type Template = { kind: 'implement' | 'repair'; task: string; body?: 'subagent' };
// FLEET-CANARY-ONE-PROBE: the bulk-open rule (bulk_open.required · bulk_open.gates.pN) is an operating value — YAML default with the
// ops-value ledger overlay on top (`eln ops-value set fleet-canary.yaml#bulk_open.required …`). gates = goal indexes that decide.
// FLEET-CANARY-OBSERVE-ONLY: required 0 = observe only (every probe still runs and mails its autopsy · bulk placement never
// waits on it) · the only valid value when no gate is on. The ops-value door refuses a combination this reader would throw on.
export function canaryPolicy(source?: string) {
  const raw = parse(source ?? readFileSync(new URL('../../../graphs/policies/fleet-canary.yaml', import.meta.url), 'utf8'));
  const p = (source === undefined ? withOpsValues('fleet-canary.yaml', raw) : raw) as typeof raw;
  const goals: Template[] = p.goals.slice(0, 3);
  const gates = goals.map((_, i) => i).filter(i => p.bulk_open?.gates?.['p' + (i + 1)] === true);
  const required = p.bulk_open?.required, observeMin = p.observe_min, prWaitMin = p.pr_wait_min;
  if (goals.map(g => g.kind).join() !== 'implement,repair,repair' || goals.some(g => !g.task?.trim() || (g.body !== undefined && (g.body !== 'subagent' || g.kind !== 'repair'))) ||
      !Number.isInteger(required) || required < 0 || required > gates.length ||
      !(typeof observeMin === 'number' && observeMin > 0) || !(typeof prWaitMin === 'number' && prWaitMin >= 0) || typeof p.file !== 'string' || !/^\.fleet-canary\/[a-z0-9-]+\.txt$/.test(p.file) ||
      typeof p.branch_prefix !== 'string' || !/^canary\/(?:[a-z0-9-]+\/)?$/.test(p.branch_prefix) ||
      p.pass.stage !== 'S10' || p.pass.reason !== 'ok') throw Error('Invalid fleet canary policy');
  return { regressions: new Set<string>(p.regression_reasons), environment: new Set<string>(p.environment_reasons), goals, gates, required: required as number, observeMin: observeMin as number, prWaitMin: prWaitMin as number, file: p.file as string, prefix: p.branch_prefix as string, pass: p.pass,
    minSpot: Math.min(goals.length, Math.max(1, Math.trunc(p.min_spot) || 1)),
    tell: (p.tell ?? []) as string[],
    trial: { goalsMax: Math.max(1, Math.trunc(p.trial?.goals_max) || 1), failMax: Math.max(1, Math.trunc(p.trial?.fail_max) || 1), files: (p.trial?.files ?? []) as string[],
      waitMin: Math.max(1, Number(p.trial?.wait_min) || 1), tell: (p.trial?.tell ?? []) as string[],
      notVersion: { classes: new Set<string>(p.trial?.not_version?.classes ?? []), reason: new RegExp(p.trial?.not_version?.reason ?? '(?!)', 'i') },
      oldest: (now: Date) => new Date(+now - Math.max(1, Math.trunc(p.trial?.fallback_days) || 1) * 86_400_000).toISOString() } };
}

// Private HQ publish context. CLI flags, titles and environment variables cannot supply it.
export interface CanaryPublication {
  installSha: string;
  head: string;
  remote: string;
  base: string;
  git: (args: string[]) => string;
}

export function verifiedCanaryDraft(args: readonly string[], publication: CanaryPublication): boolean {
  try {
    const { installSha, head, remote, base, git } = publication;
    if (![installSha, head].every(s => /^[a-f0-9]{40}$/.test(s))) return false;
    const { goals, file, prefix } = canaryPolicy();
    const branch = args[6];
    const goal = goals.find((_, i) => branch === prefix + installSha.slice(0, 12) + '-' + (i + 1));
    // Exact option layout excludes duplicate heads, repo overrides and --draft=false.
    if (!goal || args.length !== 11 || args.slice(0, 6).join(' ') !== 'pr create --draft --base ' + base + ' --head' ||
        args[7] !== '--title' || args[9] !== '--body') return false;
    const ref = 'refs/heads/' + branch;
    if (git(['ls-remote','--heads',remote,ref]) !== head + '\t' + ref) return false;
    // NUL delimiters and no rename detection keep every path visible, including deletions.
    const paths = git(['diff','--no-renames','--name-only','-z',installSha,head,'--']).split('\0').sort();
    const expected = goal.kind === 'repair' ? ['', file, file + '.test.js'] : ['', file];
    return paths.length === expected.length && paths.every((path, i) => path === expected[i]);
  } catch { return false; }
}
