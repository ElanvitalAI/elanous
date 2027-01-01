/**
 * HOSTS-FROM-REGISTRY-TAGS — the codex mirror push as a nexus graph (graphs/triggers/codex-mirror.yaml · GUARDIAN supervises).
 * Replaces the HQ crontab line `*\/30 … eln codex mirror push <h1>; … <h5>` (a fixed host list outside the nexus · 대표 12-05 15:43).
 *
 *   bun graphs/loop-agents/guardian/nodes/codex-mirror.ts targets   # code: targets = registry selector topics.codex-mirror.select
 *   bun graphs/loop-agents/guardian/nodes/codex-mirror.ts push      # code: `eln codex mirror push <h>` per target (access tokens only)
 *   bun graphs/loop-agents/guardian/nodes/codex-mirror.ts verify    # judge: this run's ledger line covers every target with ok
 *   bun graphs/loop-agents/guardian/nodes/codex-mirror.ts relay-renew  # code: `eln secret lease brain-relay --renew --allowed` (allow list = hosts)
 *   bun graphs/loop-agents/guardian/nodes/codex-mirror.ts relay-verify # judge: no allow-listed host is about to lose the HQ brain relay
 * Each prints one JSON line `{ outcome, … }` (the trigger runner routes on it). State between nodes: {stateRoot}/host-registry/
 * codex-mirror/run.json · ledger: {stateRoot}/loops/codex-mirror.jsonl (one line per run — the trigger's goal).
 * 세 얼굴: 관측 = the ledger line (targets · per-host rc · first output line) · 판단 근거 = the registry selector (YAML topic) ·
 *          수복과 인계 = a host that fails is retried next run; verify fails the run → the trigger's failure card goes to GUARDIAN.
 *          A retired / untagged host is simply not a target — no list to edit.
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { effectiveInstanceRoot } from '../../../../src/instance/resolve.js';
import { elanousCliArgv } from '../../../../src/instance/cli-bin.js';
import { hostsByTag, loadHostTagSchema, resourceFacts, type HostTagSchema, type ResourceFacts } from '../../../../src/kit/resource-facts/index.js';
import type { StaticLeaseResult } from '../../../../src/secret/static-lease.js';
import { isCodexOnlyHost } from '../../../../src/kit/resource-facts/codex-only-host.js';
import { defaultSpotHost } from '../../../../src/secret/static-lease.js';
import { dropEndedLeaseHostsLive } from '../../../../src/secret/lease-allow-list.js';
import { getElanousConfigDir } from '../../../../src/elanous-config-dir.js';
import { autopsyStep } from './organs.js';

export const TOPIC = 'codex-mirror';

export interface MirrorRun { runId: string; at: string; selector: string; targets: string[]; /** targets that get the Codex loan and nothing else */ codexOnly?: string[]; results?: Array<{ host: string; rc: number; line: string }> }
/** One allow-listed host's relay lease after this run · `gone` = the machine left the tailnet, so there is nobody to renew. */
export interface RelayLeaseRow { host: string; ok: boolean; gone?: boolean; action?: string; expiresAt?: string; why?: string }
export interface RelayRun { at: string; rows: RelayLeaseRow[]; error?: string }
export interface NodeDeps {
  stateRoot: string;
  now: () => Date;
  facts: () => ResourceFacts;
  schema: () => HostTagSchema;
  /** Is this host rented as a spot? Default = the spot fleet ledger. */
  spotHost?: (host: string) => boolean;
  /** One push · returns rc and the first output line. */
  push: (host: string, codexOnly?: boolean) => { rc: number; line: string };
  /** Renew every allow-listed relay lease. Throws when the renewal could not be read. */
  renewRelay: () => RelayLeaseRow[];
  /** Take the machines that ended out of the lease allow list → their names. */
  dropEnded?: () => string[];
}

const runPath = (root: string) => join(root, 'host-registry', 'codex-mirror', 'run.json');
export const ledgerPath = (root: string) => join(root, 'loops', 'codex-mirror.jsonl');
const relayPath = (root: string) => join(root, 'host-registry', 'codex-mirror', 'relay-lease.json');
const writeJson = (p: string, v: unknown) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, `${JSON.stringify(v)}\n`); };
const readRelay = (root: string): RelayRun | null => { try { return JSON.parse(readFileSync(relayPath(root), 'utf8')) as RelayRun; } catch { return null; } };
const relayBad = (r: RelayRun | null) => !r ? ['no relay-lease.json'] : r.error ? [r.error] : r.rows.filter(x => !x.ok && !x.gone).map(x => `${x.host} ${x.why ?? ''}`.trim());
const readRun = (root: string): MirrorRun | null => { try { return JSON.parse(readFileSync(runPath(root), 'utf8')) as MirrorRun; } catch { return null; } };

/** Pure-ish: the targets now = active · ready hosts the YAML topic selector picks, never an HQ host (the token owner). */
export function mirrorTargets(facts: ResourceFacts, schema: HostTagSchema, spotHost: (host: string) => boolean = defaultSpotHost): { selector: string; targets: string[]; codexOnly?: string[]; skipped: Array<{ host: string; reason: 'hq' | 'spot' }> } {
  const topic = schema.topics[TOPIC];
  if (!topic) throw new Error(`host-registry.yaml has no topics.${TOPIC}`);
  const hq = new Set(facts.hosts.filter(h => h.hq).map(h => h.host));
  const selected = hostsByTag(topic.select, { facts, schema });
  // CODEX-MIRROR-TARGETS-DROP-TAGGED-HOST-1: an HQ host the selector picked is skipped with a reason, never silently dropped.
  // SPOT-NO-LOGIN-COPY: a spot gets no login. An unread fleet ledger throws: skipping every host would end the run quietly while the
  // fixed servers' logins run out.
  const why = new Map(selected.map(h => [h, hq.has(h) ? 'hq' as const : spotHost(h) ? 'spot' as const : null]));
  const targets = selected.filter(h => !why.get(h));
  const codexOnly = targets.filter(h => isCodexOnlyHost(h, facts.hosts));
  return { selector: topic.select, targets, ...(codexOnly.length ? { codexOnly } : {}), skipped: selected.flatMap(h => { const reason = why.get(h); return reason ? [{ host: h, reason }] : []; }) };
}

export function runNode(step: string, d: NodeDeps): Record<string, unknown> {
  if (step === 'targets') {
    // The last run's record must not stand in for a run that chose no targets: autopsy would blame the old run.
    rmSync(runPath(d.stateRoot), { force: true });
    const { selector, targets, codexOnly, skipped } = mirrorTargets(d.facts(), d.schema(), d.spotHost);
    const at = d.now().toISOString();
    writeJson(runPath(d.stateRoot), { runId: `cm-${at}`, at, selector, targets, ...(codexOnly ? { codexOnly } : {}) } satisfies MirrorRun);
    return { outcome: targets.length ? 'ok' : 'none', selector, targets, ...(codexOnly ? { codexOnly } : {}), skipped };
  }
  // BRAIN-RELAY-LEASE-RENEW: first in the graph, so a failed codex push never costs the hosts their relay. Judged at the end.
  if (step === 'relay-renew') {
    let dropped: string[] = [], dropError: string | undefined;
    try { dropped = d.dropEnded?.() ?? []; } catch (e) { dropError = (e as Error).message.slice(0, 300); } // the list stays as it was
    let relay: RelayRun;
    try { relay = { at: d.now().toISOString(), rows: d.renewRelay() }; }
    catch (e) { relay = { at: d.now().toISOString(), rows: [], error: (e as Error).message.slice(0, 300) }; }
    writeJson(relayPath(d.stateRoot), relay);
    return { outcome: 'ok', relay: relay.rows, ...(dropped.length ? { dropped } : {}), ...(dropError ? { dropError } : {}), ...(relay.error ? { error: relay.error } : {}) };
  }
  if (step === 'relay-verify') {
    const bad = relayBad(readRelay(d.stateRoot));
    return bad.length ? { outcome: 'fail', why: `relay lease not renewed: ${bad.join(' · ')}` } : { outcome: 'ok' };
  }
  const run = readRun(d.stateRoot);
  if (step === 'autopsy') {
    // A failed run → classified autopsy row ⊕ lesson (organs.ts autopsyStep) — the class names the failing hosts and their first line.
    const bad = (run?.results ?? []).filter(r => r.rc !== 0);
    const cause = relayBad(readRelay(d.stateRoot)).some(x => x.endsWith(' revoke-pending')) ? { cls: 'relay-lease-not-renewed', detail: relayBad(readRelay(d.stateRoot)).join(' · ').slice(0, 300) }
      : !run ? { cls: 'targets-failed', detail: 'targets wrote no run.json (host registry, tag schema or spot fleet ledger read failed)' }
      : !run.results ? { cls: 'push-not-recorded', detail: `${run.runId}: push never wrote its results` }
      : bad.length ? { cls: `push-failed:${bad.map(r => r.host).sort().join('+')}`, detail: bad.map(r => `${r.host} rc=${r.rc} ${r.line}`).join(' · ').slice(0, 300) }
      : relayBad(readRelay(d.stateRoot)).length ? { cls: 'relay-lease-not-renewed', detail: relayBad(readRelay(d.stateRoot)).join(' · ').slice(0, 300) }
      : { cls: 'verify-mismatch', detail: `${run.runId}: results ok but the ledger line did not cover every target` };
    return autopsyStep(d.stateRoot, 'codex-mirror', cause, d.now());
  }
  if (!run) return { outcome: 'error', error: 'no run.json — targets did not run' };
  if (step === 'push') {
    const results = run.targets.map(h => ({ host: h, ...d.push(h, run.codexOnly?.includes(h)) }));
    const line = { at: d.now().toISOString(), runId: run.runId, selector: run.selector, targets: run.targets, codexOnly: run.codexOnly, results, by: 'loop:guardian' };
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
  return { outcome: 'error', error: `unknown step ${step} (relay-renew · targets · push · verify · relay-verify · autopsy)` };
}

/** The renewal's JSON line → rows. No JSON line = unread, never «nothing to renew». */
export function relayRows(stdout: string, detail: string): RelayLeaseRow[] {
  const line = stdout.split('\n').find(l => l.startsWith('[{') || l === '[]');
  if (!line) throw new Error(`relay lease renewal gave no result (${detail.slice(0, 200)})`);
  return (JSON.parse(line) as StaticLeaseResult[]).map(r => r.ok
    ? { host: r.record.target, ok: true, action: r.action, expiresAt: r.record.expiresAt }
    : { host: r.target, ok: false, why: r.reason, ...(r.reason === 'not-tailnet' ? { gone: true } : {}) });
}

export function liveDeps(): NodeDeps {
  return {
    stateRoot: effectiveInstanceRoot(), now: () => new Date(), facts: () => resourceFacts(), schema: () => loadHostTagSchema(),
    push: (host, codexOnly) => {
      const [cmd, ...pre] = elanousCliArgv();
      const r = spawnSync(cmd!, [...pre, 'codex', 'mirror', 'push', host, ...(codexOnly ? ['--only', 'codex'] : [])], { encoding: 'utf8', timeout: 180_000, env: process.env });
      const out = `${r.stdout ?? ''}${r.stderr ?? ''}`.split('\n').map(s => s.trim()).filter(Boolean);
      return { rc: r.status ?? 1, line: (out.find(l => /설치 완료|codex=|실패|error/iu.test(l)) ?? out[0] ?? '').slice(0, 300) };
    },
    dropEnded: () => dropEndedLeaseHostsLive(getElanousConfigDir()),
    renewRelay: () => {
      const [cmd, ...pre] = elanousCliArgv();
      const r = spawnSync(cmd!, [...pre, 'secret', 'lease', 'brain-relay', '--renew', '--allowed', '--json'], { encoding: 'utf8', timeout: 180_000, env: process.env });
      return relayRows(r.stdout ?? '', `rc=${r.status ?? 'none'} ${(r.stderr ?? '').trim()}`);
    },
  };
}

if (import.meta.main) {
  let out: Record<string, unknown>;
  try { out = runNode(process.argv[2] ?? '', liveDeps()); } catch (e) { out = { outcome: 'error', error: (e as Error).message.slice(0, 300) }; }
  console.log(JSON.stringify(out));
}
