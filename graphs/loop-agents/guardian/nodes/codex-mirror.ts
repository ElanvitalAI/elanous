/**
 * HOSTS-FROM-REGISTRY-TAGS — the codex mirror push as a nexus graph (graphs/triggers/codex-mirror.yaml · GUARDIAN supervises).
 * Replaces the HQ crontab line `*\/30 … eln codex mirror push <h1>; … <h5>` (a fixed host list outside the nexus · 대표 12-05 15:43).
 *
 *   bun graphs/loop-agents/guardian/nodes/codex-mirror.ts targets   # code: targets = registry selector topics.codex-mirror.select
 *   bun graphs/loop-agents/guardian/nodes/codex-mirror.ts push      # code: `eln codex mirror push <h>` per target (access tokens only)
 *   bun graphs/loop-agents/guardian/nodes/codex-mirror.ts verify    # judge: this run's ledger line covers every target with ok
 * Each prints one JSON line `{ outcome, … }` (the trigger runner routes on it). State between nodes: {stateRoot}/host-registry/
 * codex-mirror/run.json · ledger: {stateRoot}/loops/codex-mirror.jsonl (one line per run — the trigger's goal).
 * 세 얼굴: 관측 = the ledger line (targets · per-host rc · first output line) · 판단 근거 = the registry selector (YAML topic) ·
 *          수복과 인계 = a host that fails is retried next run; verify fails the run → the trigger's failure card goes to GUARDIAN.
 *          A retired / untagged host is simply not a target — no list to edit.
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { effectiveInstanceRoot } from '../../../../src/instance/resolve.js';
import { elanousCliArgv } from '../../../../src/instance/cli-bin.js';
import { hostsByTag, loadHostTagSchema, resourceFacts, type HostTagSchema, type ResourceFacts } from '../../../../src/kit/resource-facts/index.js';
import { autopsyStep } from './organs.js';

export const TOPIC = 'codex-mirror';

export interface MirrorRun { runId: string; at: string; selector: string; targets: string[]; results?: Array<{ host: string; rc: number; line: string }> }
export interface NodeDeps {
  stateRoot: string;
  now: () => Date;
  facts: () => ResourceFacts;
  schema: () => HostTagSchema;
  /** One push · returns rc and the first output line. */
  push: (host: string) => { rc: number; line: string };
}

const runPath = (root: string) => join(root, 'host-registry', 'codex-mirror', 'run.json');
export const ledgerPath = (root: string) => join(root, 'loops', 'codex-mirror.jsonl');
const writeJson = (p: string, v: unknown) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, `${JSON.stringify(v)}\n`); };
const readRun = (root: string): MirrorRun | null => { try { return JSON.parse(readFileSync(runPath(root), 'utf8')) as MirrorRun; } catch { return null; } };

/** Pure-ish: the targets now = active · ready hosts the YAML topic selector picks, never an HQ host (the token owner). */
export function mirrorTargets(facts: ResourceFacts, schema: HostTagSchema): { selector: string; targets: string[]; skipped: Array<{ host: string; reason: 'hq' }> } {
  const topic = schema.topics[TOPIC];
  if (!topic) throw new Error(`host-registry.yaml has no topics.${TOPIC}`);
  const hq = new Set(facts.hosts.filter(h => h.hq).map(h => h.host));
  const selected = hostsByTag(topic.select, { facts, schema });
  // CODEX-MIRROR-TARGETS-DROP-TAGGED-HOST-1: an HQ host the selector picked is skipped with a reason, never silently dropped.
  const skipped = selected.filter(h => hq.has(h)).map(h => ({ host: h, reason: 'hq' as const }));
  return { selector: topic.select, targets: selected.filter(h => !hq.has(h)), skipped };
}

export function runNode(step: string, d: NodeDeps): Record<string, unknown> {
  if (step === 'targets') {
    const { selector, targets, skipped } = mirrorTargets(d.facts(), d.schema());
    const at = d.now().toISOString();
    writeJson(runPath(d.stateRoot), { runId: `cm-${at}`, at, selector, targets } satisfies MirrorRun);
    return { outcome: targets.length ? 'ok' : 'none', selector, targets, skipped };
  }
  const run = readRun(d.stateRoot);
  if (step === 'autopsy') {
    // A failed run → classified autopsy row ⊕ lesson (organs.ts autopsyStep) — the class names the failing hosts and their first line.
    const bad = (run?.results ?? []).filter(r => r.rc !== 0);
    const cause = !run ? { cls: 'targets-failed', detail: 'targets wrote no run.json (registry or schema read failed)' }
      : !run.results ? { cls: 'push-not-recorded', detail: `${run.runId}: push never wrote its results` }
      : bad.length ? { cls: `push-failed:${bad.map(r => r.host).sort().join('+')}`, detail: bad.map(r => `${r.host} rc=${r.rc} ${r.line}`).join(' · ').slice(0, 300) }
      : { cls: 'verify-mismatch', detail: `${run.runId}: results ok but the ledger line did not cover every target` };
    return autopsyStep(d.stateRoot, 'codex-mirror', cause, d.now());
  }
  if (!run) return { outcome: 'error', error: 'no run.json — targets did not run' };
  if (step === 'push') {
    const results = run.targets.map(h => ({ host: h, ...d.push(h) }));
    const line = { at: d.now().toISOString(), runId: run.runId, selector: run.selector, targets: run.targets, results, by: 'loop:guardian' };
    mkdirSync(dirname(ledgerPath(d.stateRoot)), { recursive: true });
    appendFileSync(ledgerPath(d.stateRoot), `${JSON.stringify(line)}\n`);
    writeJson(runPath(d.stateRoot), { ...run, results });
    const failed = results.filter(r => r.rc !== 0).map(r => r.host);
    return { outcome: failed.length ? 'fail' : 'ok', pushed: results.length - failed.length, failed };
  }
  if (step === 'verify') {
    // judge: the ledger's line for THIS run names every target with rc 0 (a missing line = the push never recorded).
    let lines: Array<{ runId?: string; results?: Array<{ host: string; rc: number }> }> = [];
    try { lines = readFileSync(ledgerPath(d.stateRoot), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { /* none */ }
    const mine = lines.reverse().find(l => l.runId === run.runId);
    if (!mine) return { outcome: 'fail', why: `no ledger line for ${run.runId}` };
    const bad = run.targets.filter(h => !(mine.results ?? []).some(r => r.host === h && r.rc === 0));
    return bad.length ? { outcome: 'fail', why: `not mirrored: ${bad.join(' ')}` } : { outcome: 'ok', mirrored: run.targets };
  }
  return { outcome: 'error', error: `unknown step ${step} (targets · push · verify · autopsy)` };
}

export function liveDeps(): NodeDeps {
  return {
    stateRoot: effectiveInstanceRoot(), now: () => new Date(), facts: () => resourceFacts(), schema: () => loadHostTagSchema(),
    push: (host) => {
      const [cmd, ...pre] = elanousCliArgv();
      const r = spawnSync(cmd!, [...pre, 'codex', 'mirror', 'push', host], { encoding: 'utf8', timeout: 180_000, env: process.env });
      const out = `${r.stdout ?? ''}${r.stderr ?? ''}`.split('\n').map(s => s.trim()).filter(Boolean);
      return { rc: r.status ?? 1, line: (out.find(l => /설치 완료|codex=|실패|error/iu.test(l)) ?? out[0] ?? '').slice(0, 300) };
    },
  };
}

if (import.meta.main) {
  let out: Record<string, unknown>;
  try { out = runNode(process.argv[2] ?? '', liveDeps()); } catch (e) { out = { outcome: 'error', error: (e as Error).message.slice(0, 300) }; }
  console.log(JSON.stringify(out));
}
