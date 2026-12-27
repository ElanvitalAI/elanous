#!/usr/bin/env bun
import { showcaseFeatures } from '../../src/video-pipeline/showcase-features.js';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BLOCKING_METRIC_NAMES, WARNING_ONLY, publishApprovalHoldReasons } from './auto-approve-node.js';
import { beginLandingMerge, landingFreezeMessage } from '../../src/release-loop/landing-freeze.js';
import { debug } from '../../src/debug/log.js';
import { registerStandaloneLogSink } from '../../src/domains/standalone-log-sink.js';
import { effectiveInstanceRoot } from '../../src/instance/resolve.js';
import { getSchedule } from '../../src/release-loop/release-schedule.js';
import { prereleaseKind } from './release-version.js';
import { hasPassingEmergencyPublishGate } from './emergency-publish-authorization.js';
import { publishAtError } from './publish-at.js';
import { validatedTuiRegress } from './tui-node-checks.js';
import { errorResult, finishNode, lastResult, nodeOutput, readGraphContext, runCommand, signedT6KnownIssueGatePassed, signedT6PwaKnownIssue, type CommandRunner, type GraphContext } from './node-verdict.js';
import { T6_PWA_WAIVER } from '../../src/graph-runner/release-pwa-known-issue.js';
import { releaseCutRecord } from './release-cut-record.js';

/** The approval output alone is not authority: the runner also stores a one-winner decision claim for this visit. */
export function hasRecordedPublishApproval(context: GraphContext, root: string): boolean {
  const runId = context.runId;
  const approval = context.outputs['approve-publish'];
  if (!runId || !/^[A-Za-z0-9_-]+$/.test(runId) || approval?.outcome !== 'approved'
    || approval.graphId !== 'release-loop' || approval.runId !== runId || approval.nodeId !== 'approve-publish'
    || typeof approval.decidedAt !== 'string' || Number.isNaN(Date.parse(approval.decidedAt))) return false;
  try {
    const statePath = join(root, 'graph-runs', 'release-loop', `${runId}.json`);
    const state = JSON.parse(readFileSync(statePath, 'utf8')) as {
      graphId?: string; runId?: string; path?: string[];
      nodes?: Array<{ nodeId?: string; ok?: boolean; output?: unknown; decidedAt?: string }>;
    };
    const visit = state.path?.lastIndexOf('approve-publish') ?? -1;
    if (state.graphId !== 'release-loop' || state.runId !== runId || state.path?.at(-1) !== 'publish'
      || visit < 0 || !Array.isArray(state.nodes)) return false;
    const node = state.nodes.filter((item) => item.nodeId === 'approve-publish').at(-1);
    const output = typeof node?.output === 'string' ? JSON.parse(node.output) as Record<string, unknown> : null;
    if (!node?.ok || node.decidedAt !== approval.decidedAt || output?.runId !== runId
      || output?.decidedAt !== approval.decidedAt || output?.outcome !== 'approved') return false;
    const claim = JSON.parse(readFileSync(`${statePath}.${visit + 1}.decision.json`, 'utf8')) as Record<string, unknown>;
    return claim.nodeId === 'approve-publish' && claim.decision === 'approved'
      && claim.decidedAt === approval.decidedAt;
  } catch { return false; }
}

/** A persisted PWA waiver remains a publish gate even if the current context identity was changed. */
function hasRecordedPwaWaiver(context: GraphContext, root: string): boolean {
  const accepted = context.input.acceptedRegressions;
  if (Array.isArray(accepted) && accepted.some((item: unknown) => item && typeof item === 'object' &&
    (item as { id?: unknown }).id === 'waive:pwa')) return true;
  if (!context.runId || !/^[A-Za-z0-9_-]+$/.test(context.runId)) return false;
  try {
    const state = JSON.parse(readFileSync(join(root, 'graph-runs/release-loop', `${context.runId}.json`), 'utf8')) as {
      fanOuts?: Record<string, { branches?: Record<string, Record<string, unknown>> }>;
    };
    const branch = state.fanOuts?.['traffic-gate-passed:ok']?.branches?.pwa;
    return !!branch && Object.hasOwn(branch, 'waiver');
  } catch { return false; }
}

/** Warning rows may be repeated, but each of the eight fixed gates must occur exactly once in its declared order. */
export function hasMeasuredApprovalMetrics(metrics: unknown): boolean {
  if (!Array.isArray(metrics) || !metrics.every((row: unknown) => row && typeof row === 'object'
    && typeof (row as Record<string, unknown>).name === 'string'
    && (row as Record<string, unknown>).verdict === 'pass')) return false;
  const rows = metrics as Array<{ name: string; verdict: string }>;
  const fixed = rows.filter((row) => !WARNING_ONLY.has(row.name));
  return fixed.length === BLOCKING_METRIC_NAMES.length
    && BLOCKING_METRIC_NAMES.every((name, index) => fixed[index]?.name === name)
    && rows.some((row) => row.name === 'tui-regress')
    && rows.some((row) => row.name === 'mac-smoke');
}

export function publicNotes(markdown: string, pages: { pages: Array<{ id: string; slug?: string; source?: string }> }): string {
  if (!Array.isArray(pages.pages)) throw new Error('invalid public pages registry');
  const byFile = new Map(pages.pages.filter((p) => p.source).map((p) => [p.source!.split('/').at(-1), p]));
  if (!/^# [^\n]+\r?\n/.test(markdown)) throw new Error('release notes heading missing');
  const body = markdown.replace(/^# [^\n]+\r?\n(?:\r?\n)?/, '');
  return body.replace(/\[([^\]]+)\]\(([^)#?]+\.md)\)/g, (original, label: string, path: string) => {
    if (/^[a-z]+:\/\//i.test(path)) return original;
    const page = byFile.get(path.split('/').at(-1));
    if (!page) throw new Error(`no public page for link: ${path}`);
    return `[${label}](https://docs.elanous.ai${(page.slug ?? `/${page.id}`).replace(/\/$/, '')})`;
  });
}

/** RELEASE-REHEARSAL-RC: prerelease notes open with a label, so nobody mistakes a rehearsal for the stable release. */
export function labelPrerelease(version: string, body: string): string {
  if (prereleaseKind(version) === null) return body;
  return `> **Pre-release** — ${version} is a pre-release, not the latest version. Install it with \`npm i -g elanous@next\`; \`latest\` stays on the current stable release.\n\n${body}`;
}

/** Polls each release asset until it answers 200 (following redirects). Returns the names still missing. */
export function waitForAssets(run: CommandRunner, repo: string, tag: string, names: readonly string[], waitSeconds: unknown = 600,
  sleep: (ms: number) => void = (ms) => Bun.sleepSync(ms)): string[] {
  if (!repo || names.length === 0) return [];
  const limit = typeof waitSeconds === 'number' && Number.isFinite(waitSeconds) && waitSeconds >= 0 ? Math.min(waitSeconds, 1800) : 600;
  let pending = [...names];
  for (let waited = 0; ; waited += 15) {
    pending = pending.filter((name) => {
      const probe = run('curl', ['-sIL', '-o', '/dev/null', '-w', '%{http_code}', '-m', '20', `https://github.com/${repo}/releases/download/${tag}/${name}`]);
      return probe.stdout.trim() !== '200';
    });
    if (pending.length === 0 || waited >= limit) return pending;
    sleep(15_000);
  }
}

export function runPublish(run: CommandRunner = runCommand, prodFreezeRoot?: string,
  clock: { now: () => number; sleep: (ms: number) => void } = { now: Date.now, sleep: Bun.sleepSync },
  approvalRoot = effectiveInstanceRoot(),
  schedule: (version: string) => { publishAt?: string | null } | null = (v) => getSchedule(v, approvalRoot)) {
  const context = readGraphContext();
  // A resumed graph once invoked this irreversible node at npm-publish, docs-land, and failed.
  // The runner's context is the authority: only the publish visit may publish.
  if (context.nodeId !== 'publish') throw new Error(`publish node context mismatch: expected publish, got ${context.nodeId ?? 'missing'}`);
  const version = context.input.version;
  // A measured automatic decision or the existing human approval must authorize publication.
  const auto = context.outputs['auto-approve'];
  const regress = validatedTuiRegress(context.outputs.tui?.regress);
  const approvedForRun = hasRecordedPublishApproval(context, approvalRoot);
  if (!approvedForRun &&
    !(publishApprovalHoldReasons(context).length === 0 && auto?.outcome === 'ok' && auto.decidedBy === 'release-loop metrics'
      && !('unmeasured' in regress) && regress.pass === 7 && regress.fail === 0
      && typeof context.runId === 'string' && context.runId.length > 0 && auto.runId === context.runId
      && auto.tuiSubcheck && typeof auto.tuiSubcheck === 'object'
      && (auto.tuiSubcheck as Record<string, unknown>).runId === context.runId
      && (auto.tuiSubcheck as Record<string, unknown>).level === 'ok'
      && (auto.tuiSubcheck as Record<string, unknown>).fail === 0
      && Array.isArray((auto.tuiSubcheck as Record<string, unknown>).failedCheckIds)
      && ((auto.tuiSubcheck as Record<string, unknown>).failedCheckIds as unknown[]).length === 0
      && (auto.tuiSubcheck as Record<string, unknown>).approvalRequired === false
      // Eight fixed metrics; the TUI subcheck is outside that count but its fail/unmeasured verdict still blocks auto-publish.
      && hasMeasuredApprovalMetrics(auto.metrics))) {
    return { outcome: 'fail' as const, verdict: 'fail' as const, summary: 'publish blocked: neither auto-approve nor approve-publish approved' };
  }
  const gate = context.outputs.gate;
  const emergencyGate = hasPassingEmergencyPublishGate(context);
  const ownerWaivedGate = gate?.verdict === 'owner-waived'
    && (gate.outcome === 'ok' || gate.outcome === 'pass(owner-waived)')
    && typeof gate.approvedBy === 'string' && gate.approvedBy.trim().length > 0
    && typeof gate.reason === 'string' && gate.reason.trim().length > 0;
  if (gate?.outcome !== 'ok' && !ownerWaivedGate && !signedT6KnownIssueGatePassed(context) && !emergencyGate)
    return { outcome: 'fail' as const, verdict: 'fail' as const, summary: 'publish blocked: gate outcome is not ok, explicitly owner-waived, or replaced by a same-run emergency gate' };
  const exactT6Pwa = context.runId === T6_PWA_WAIVER.runId && context.input.version === '0.3.15'
    && releaseCutRecord(context)?.commit === T6_PWA_WAIVER.cut;
  const pwaWaiverGate = hasRecordedPwaWaiver(context, approvalRoot) || exactT6Pwa;
  const signedPwa = pwaWaiverGate && signedT6PwaKnownIssue(context, approvalRoot);
  if (pwaWaiverGate && !signedPwa)
    return { outcome: 'fail' as const, verdict: 'fail' as const, summary: 'publish blocked: recorded PWA waiver signature or original failure differs' };
  for (const node of ['pwa', 'upgrade', 'tui', 'prepare', 'docs']) {
    if (node === 'pwa' && signedPwa) continue;
    if (context.outputs[node]?.outcome !== 'ok') return { outcome: 'fail' as const, verdict: 'fail' as const, summary: `publish blocked: ${node} outcome is not ok` };
  }
  const cut = releaseCutRecord(context);
  if (nodeOutput(context, 'prepare', 'commit') !== cut?.commit) throw new Error('prepare commit differs from release commit');
  const out = nodeOutput(context, 'prepare', 'out');
  const branch = nodeOutput(context, 'docs', 'branch');
  if (branch !== `release-docs/${version}`) throw new Error('docs branch/version mismatch');
  const notes = `release/public/docs/releases/${version}.md`;
  const doc = run('git', ['show', `${branch}:${notes}`]);
  const registry = run('git', ['show', `${branch}:website/pages.json`]);
  if (doc.status !== 0 || registry.status !== 0) throw new Error(`docs branch missing notes or pages: ${branch}`);
  if (!doc.stdout.startsWith(`# ${version}\n`)) throw new Error('release notes version mismatch');
  const features = showcaseFeatures(doc.stdout);
  const body = labelPrerelease(version, publicNotes(doc.stdout, JSON.parse(registry.stdout)));
  if (context.input.publishAt !== undefined) {
    const at = context.input.publishAt;
    if (typeof at !== 'string' || publishAtError(at) !== null) {
      throw new Error('invalid publishAt in release run input');
    }
    const inputDeadline = Date.parse(at);
    while (true) {
      const scheduledAt = schedule(version)?.publishAt;
      const deadline = Math.max(inputDeadline, scheduledAt ? Date.parse(scheduledAt) : 0);
      if (clock.now() >= deadline) break;
      const remaining = deadline - clock.now();
      clock.sleep(Math.min(remaining, 60_000));
    }
  }
  const dir = mkdtempSync(join(tmpdir(), 'release-publish-notes-'));
  try {
    const file = join(dir, 'notes.md');
    writeFileSync(file, body);
    const expectedBranch = `release/${version}`;
    if (context.input.branchCut === true) {
      if (cut?.branch !== expectedBranch) {
        return { outcome: 'fail' as const, verdict: 'fail' as const, summary: `publish blocked: release branch identity differs from ${expectedBranch}` };
      }
      const ref = `refs/heads/${expectedBranch}`;
      const remote = run('git', ['ls-remote', '--exit-code', '--heads', 'origin', ref]);
      const [tip, advertisedRef] = remote.stdout.trim().split(/\s+/);
      if (remote.status !== 0 || advertisedRef !== ref || !tip || !/^[0-9a-f]{40}$/.test(tip) || tip !== cut.commit) {
        return { outcome: 'fail' as const, verdict: 'fail' as const, summary: `publish blocked: release cut SHA differs from ${ref}` };
      }
    }
    // Same in-flight marker as merges: `freeze on` waits for a publication that already passed this check.
    // Unlike a merge, a frozen publication is not queued: it fails, and the release run is run again after `freeze off`.
    const landing = beginLandingMerge(undefined, undefined, prodFreezeRoot);
    const frozen = landing.frozen;
    if (frozen) {
      landing.end(); // already released by beginLandingMerge when frozen; kept explicit so no path leaves a marker
      debug.log('release.run', context.input.forceFreeze === true ? 'freeze-forced' : 'frozen', { version, reason: frozen.reason, until: frozen.until, node: 'publish' });
      if (context.input.forceFreeze !== true) return { outcome: 'fail' as const, verdict: 'fail' as const, summary: `publish blocked: ${landingFreezeMessage(frozen)}` };
    }
    let published: ReturnType<typeof run>;
    // The graph recipe no longer bounds this node (it may wait for publishAt), so the irreversible publication itself
    // keeps the former 30-minute bound on every run — with or without publishAt.
    try { published = run('bun', ['bin/elanous.mjs', 'release', 'publish', '--dir', out, '--notes-file', file, '--yes', '--json'], undefined, 1_800_000); }
    finally { landing.end(); }
    if (published.stderr) process.stderr.write(published.stderr);
    // Keep the command's complete streams in the graph node receipt. The graph runner redacts credentials
    // before persisting command output, while this structured copy lets a partial/failed publish be audited.
    const processEvidence = { status: published.status, stdout: published.stdout, stderr: published.stderr };
    const result = lastResult(published);
    const reportedAssets = result?.assets;
    const assetsKnown = Array.isArray(reportedAssets);
    const declaredAssets: unknown[] = assetsKnown ? reportedAssets : [];
    const names = declaredAssets.filter((asset): asset is string => typeof asset === 'string').map((asset) => asset.split('/').at(-1)!);
    const tag = typeof result?.tag === 'string' ? result.tag : undefined;
    if (result?.published === true && tag !== undefined && tag !== `v${version}`)
      throw new Error(`publish tag mismatch: expected v${version}, received ${tag}`);
    if (result?.published === true && (published.status !== 0 || result.ok !== true || !assetsKnown)) {
      const reason = !assetsKnown ? 'asset inventory was not reported' : result.error ?? (published.stderr.trim() || `exit=${String(published.status)}`);
      return { outcome: 'partial' as const, verdict: 'fail' as const, showcaseFeatures: features,
        summary: `release v${tag ?? version} was published but could not be fully verified: ${reason}`,
        ...(tag === undefined ? {} : { tag }),
        partialPublish: { ...(tag === undefined ? {} : { tag }), published: true, pendingAssets: [], pendingAssetsKnown: false,
          declaredAssets: names, assetsDeclaredKnown: assetsKnown, assetsVerified: false },
        publishProcess: processEvidence };
    }
    if (result?.published !== true && result?.published !== false) {
      const tag = `v${version}`;
      return { outcome: 'unknown' as const, verdict: 'fail' as const, tag, showcaseFeatures: features,
        summary: `release ${tag} publication status is unknown; verify npm, GitHub release, and tag before recovery`,
        publicationVerification: { state: 'unknown', commands: [
          `npm view elanous@${version} version`,
          `gh release view ${tag} --repo ElanvitalAI/elanous`,
          `git ls-remote --tags https://github.com/ElanvitalAI/elanous.git refs/tags/${tag}`,
        ] },
        partialPublish: { published: 'unknown', pendingAssets: [], pendingAssetsKnown: false, assetsVerified: false },
        publishProcess: processEvidence };
    }
    if (published.status !== 0 && result?.published !== true) return { outcome: 'error' as const, verdict: 'fail' as const, summary: `release publish failed before publication: ${result?.error ?? (published.stderr.trim() || `exit=${String(published.status)}`)}`, publishProcess: processEvidence };
    if (published.status !== 0 || result?.ok !== true || result.published !== true || result.tag !== `v${version}`) {
      return { outcome: 'error' as const, verdict: 'fail' as const,
        summary: `release publish incomplete or tag mismatch: ${result?.error ?? (published.stderr.trim() || `exit=${String(published.status)}`)}`,
        publishProcess: processEvidence };
    }
    // REL3 — «published» only once every asset downloads. 10-01: the run went on to verify before GitHub served the
    // assets (release created 13:16Z, assets 13:20Z, run ended 13:15Z) and verify failed on a missing installer.
    const repo = typeof result.publicRepo === 'string' ? result.publicRepo : '';
    const pending = waitForAssets(run, repo, `v${version}`, names, context.input.assetWaitSeconds);
    if (pending.length) return { outcome: 'partial' as const, verdict: 'fail' as const, showcaseFeatures: features, summary: `published v${version} but assets are still pending: ${pending.join(', ')}`, tag: `v${version}`, partialPublish: { tag: `v${version}`, published: true, pendingAssets: pending, pendingAssetsKnown: true, assetsVerified: false }, publishProcess: processEvidence };
    return { outcome: 'ok' as const, verdict: 'pass' as const, summary: `published v${version} · ${names.length} assets downloadable`, showcaseFeatures: features, tag: `v${version}`, publishProcess: processEvidence };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

if (import.meta.main) {
  // GATE-OBS2-2 — the release graph spawns this node as its own process, which inherits no daemon sink. Without this the
  // `release-loop.publish / result` event (the one that says whether the irreversible publication actually happened) stayed
  // in the file trail and `elanous logs` read 0 rows. Same pattern as gate-node.ts and auto-approve-node.ts (GATE-OBS2-1).
  // Observability must never stop the publication node — a failed sink registration is skipped (fail-soft).
  try { await registerStandaloneLogSink('release-loop'); } catch { /* fail-soft: the verdict still goes to stdout */ }
  let version = '';
  try { version = readGraphContext().input.version; process.exitCode = finishNode('publish', version, runPublish()); }
  catch (error) { process.exitCode = finishNode('publish', version, errorResult(error)); }
}
