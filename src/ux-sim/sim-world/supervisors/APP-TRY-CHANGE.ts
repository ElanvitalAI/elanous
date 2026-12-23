// APP-TRY-CHANGE — the scene (#469132 @271a5f7e8462e). Synthetic change events through the REAL entry point
// (src/nexus/apps/app-try-change.ts · AppTryChangeManager: startPreview · apply · discard):
//   C1 clean apply — the live checkpoint still matches the base → one commit, applied, replay refused.
//   C2 drift — the live version moved while the preview was open → apply REFUSES (zero commits) and
//      surfaces the three explicit choices (rebase-onto-latest · apply-as-new-version · discard).
//   C3 rebase-onto-latest — the session base moves onto the live checkpoint, then commits.
//   C4 apply-as-new-version — commits on the ORIGINAL base (kept v1).
//   C5 discard — zero commits, session discarded, every later resolution refused.
// The disabling mutation (`mutation = true`) imports a copy of the manager whose drift comparison is
// switched off (`false || false`): the same events must come out RED — the drifted apply silently
// overwrites the moved live version instead of refusing.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AppTryChangeManager, type ApplyTryChangeOutcome } from '../../../nexus/apps/app-try-change.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const T0 = 1_760_000_000_000;
const REAL_ENTRY = join(import.meta.dir, '../../../nexus/apps/app-try-change.ts');
const BASE = { versionId: 'v1', fingerprint: 'fp-1' } as const;
const DRIFTED_LIVE = { versionId: 'v2', fingerprint: 'fp-live-2' } as const;

/** Load the real manager (live) or a mutated copy whose drift comparison is disabled (mutation). */
async function loadManager(root: string, mutation: boolean): Promise<typeof AppTryChangeManager> {
  if (!mutation) return AppTryChangeManager;
  const src = readFileSync(REAL_ENTRY, 'utf8');
  // The disabling mutation: both drift comparisons become false — drift is never detected.
  const mutated = src
    .replace('options.currentLive.versionId !== existing.baseVersionId', 'false')
    .replace('options.currentLive.fingerprint !== existing.baseFingerprint', 'false');
  if (mutated === src) throw new Error('APP-TRY-CHANGE disabling mutation did not apply');
  const dst = join(root, 'app-try-change.drift-off.ts');
  writeFileSync(dst, mutated);
  const loaded = (await import(dst)) as { AppTryChangeManager: typeof AppTryChangeManager };
  return loaded.AppTryChangeManager;
}

/** One compact row per apply/discard outcome — the shape the proof compares. */
function applyRow(outcome: ApplyTryChangeOutcome): (string | number | readonly string[])[] {
  if (outcome.ok) return ['ok', outcome.appliedVersionId, outcome.session.status];
  if (outcome.reason === 'drift-detected') return [outcome.reason, outcome.currentVersionId, outcome.choices];
  return [outcome.reason, outcome.session?.status ?? 'missing'];
}

export interface AppTryChangeSeen {
  readonly clean: { readonly status: string; readonly commits: number; readonly apply: readonly (string | number | readonly string[])[]; readonly replay: readonly (string | number | readonly string[])[] };
  readonly drift: { readonly refusal: { readonly commits: number; readonly status: string; readonly latest: string | undefined }; readonly apply: readonly (string | number | readonly string[])[] };
  readonly rebase: { readonly apply: readonly (string | number | readonly string[])[]; readonly commits: number; readonly base: string | undefined };
  readonly asNew: { readonly apply: readonly (string | number | readonly string[])[]; readonly base: string | undefined };
  readonly discard: { readonly discard: readonly string[]; readonly replay: readonly (string | number | readonly string[])[]; readonly discardReplay: readonly string[]; readonly commits: number };
  readonly sessions: readonly string[];
}

/** Run the same synthetic change events and return what was SEEN plus what the contract EXPECTS. */
export async function appTryChangeProof(root: string, mutation = false): Promise<{ seen: AppTryChangeSeen; expected: AppTryChangeSeen }> {
  const Manager = await loadManager(root, mutation);
  const manager = new Manager({ now: () => new Date(T0) });
  const openPreview = (changeId: string, summary: string) => manager.startPreview({
    changeId, appId: 'shop-demo', baseCheckpoint: BASE,
    previewVersionId: 'v2-preview', previewFingerprint: 'fp-2',
    previewUrl: 'https://preview.example.test/shop-demo', summary,
  });

  // C1 — clean apply: the live checkpoint still matches the base.
  const clean = openPreview('try-clean', 'Add dark header theme');
  let cleanCommits = 0;
  const cleanApply = await manager.apply({
    changeId: clean.changeId, currentLive: BASE,
    commitNewVersion: () => { cleanCommits += 1; return { versionId: 'v2' }; },
  });
  const cleanReplay = await manager.apply({
    changeId: clean.changeId, currentLive: BASE,
    commitNewVersion: () => { cleanCommits += 1; return { versionId: 'v9' }; },
  });

  // C2 — drift: the live version moved while the preview was open.
  const drift = openPreview('try-drift', 'Update pricing badge');
  let driftCommits = 0;
  const driftApply = await manager.apply({
    changeId: drift.changeId, currentLive: DRIFTED_LIVE,
    commitNewVersion: () => { driftCommits += 1; return { versionId: 'v3' }; },
  });
  const driftSession = manager.get(drift.changeId);
  // Snapshot the counter at the refusal boundary — C3 rebase legitimately commits on this counter afterwards.
  const refusalCommits = driftCommits;

  // C3 — rebase-onto-latest: the session base moves onto the live checkpoint, then commits.
  const rebase = await manager.apply({
    changeId: drift.changeId, currentLive: DRIFTED_LIVE, driftChoice: 'rebase-onto-latest',
    commitNewVersion: (session) => { driftCommits += 1; return { versionId: session.baseVersionId === 'v2' ? 'v3' : 'WRONG' }; },
  });

  // C4 — apply-as-new-version: commits on the ORIGINAL base (kept v1).
  const asNew = openPreview('try-as-new', 'Apply anyway');
  let asNewCommits = 0;
  const asNewApply = await manager.apply({
    changeId: asNew.changeId, currentLive: DRIFTED_LIVE, driftChoice: 'apply-as-new-version',
    commitNewVersion: (session) => { asNewCommits += 1; return { versionId: session.baseVersionId === 'v1' ? 'v3-new' : 'WRONG' }; },
  });

  // C5 — discard: zero commits, and every later resolution is refused.
  const toss = openPreview('try-toss', 'Temporary experiment');
  let tossCommits = 0;
  const tossDiscard = manager.discard(toss.changeId);
  const tossReplay = await manager.apply({
    changeId: toss.changeId, currentLive: BASE,
    commitNewVersion: () => { tossCommits += 1; return { versionId: 'NEVER' }; },
  });
  const tossDiscardReplay = manager.discard(toss.changeId);

  const seen: AppTryChangeSeen = {
    clean: { status: clean.status, commits: cleanCommits, apply: applyRow(cleanApply), replay: applyRow(cleanReplay) },
    drift: {
      refusal: { commits: refusalCommits, status: driftSession?.status ?? 'missing', latest: driftSession?.driftLatestVersionId },
      apply: applyRow(driftApply),
    },
    rebase: { apply: applyRow(rebase), commits: driftCommits, base: manager.get(drift.changeId)?.baseVersionId },
    asNew: { apply: applyRow(asNewApply), base: manager.get(asNew.changeId)?.baseVersionId },
    discard: {
      discard: tossDiscard.ok ? ['ok', tossDiscard.session.status] : [tossDiscard.reason],
      replay: applyRow(tossReplay),
      discardReplay: tossDiscardReplay.ok ? ['ok', tossDiscardReplay.session.status] : [tossDiscardReplay.reason],
      commits: tossCommits,
    },
    sessions: manager.listForApp('shop-demo').map((s) => `${s.changeId}:${s.status}`).sort(),
  };
  const expected: AppTryChangeSeen = {
    clean: { status: 'previewing', commits: 1, apply: ['ok', 'v2', 'applied'], replay: ['already-resolved', 'applied'] },
    drift: {
      refusal: { commits: 0, status: 'drift-detected', latest: 'v2' },
      apply: ['drift-detected', 'v2', ['rebase-onto-latest', 'apply-as-new-version', 'discard']],
    },
    rebase: { apply: ['ok', 'v3', 'applied'], commits: 1, base: 'v2' },
    asNew: { apply: ['ok', 'v3-new', 'applied'], base: 'v1' },
    discard: {
      discard: ['ok', 'discarded'],
      replay: ['already-resolved', 'discarded'],
      discardReplay: ['already-resolved'],
      commits: 0,
    },
    sessions: ['try-as-new:applied', 'try-clean:applied', 'try-drift:applied', 'try-toss:discarded'],
  };
  return { seen, expected };
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const { seen, expected } = await appTryChangeProof(ctx.universeRoot, process.env.SIM_APP_TRY_CHANGE_MUTATE === '1');
  ctx.recorder.event('app.try-change.proved', seen as unknown as Record<string, unknown>);
  return JSON.stringify(seen) === JSON.stringify(expected)
    ? { ok: true }
    : { ok: false, reason: 'APP-TRY-CHANGE evidence', diff: JSON.stringify({ seen, expected }) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APP-TRY-CHANGE',
  title: 'APP-TRY-CHANGE: preview → apply/discard through the real AppTryChangeManager — drift refuses the quiet overwrite and surfaces explicit choices',
  run,
}];
