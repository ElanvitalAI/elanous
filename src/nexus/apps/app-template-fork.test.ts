// APP-TEMPLATE-FORK-UPDATE (0.4.19 · 내부 문서 `app-dev-observe-heal` §4 ③④):
// Verifies template fork (provenance tracking, zero source secrets/data carryover, immediate simulation),
// upstream update proposal as try-change (3-way smart merge, conflict choice, simulation gate,
// never auto-applied, drift rejection, discard leaves app untouched), and stale receipt recheck alerts.

import { describe, expect, test } from 'bun:test';
import {
  applyTemplateUpdateProposal,
  computeFilesDigest,
  discardTemplateUpdateProposal,
  evaluateTemplateFreshness,
  forkTemplateToApp,
  proposeTemplateUpdate,
  resolveTemplateUpdateConflicts,
  type SharedTemplateSnapshot,
  type TemplateSimulationRunner,
} from './app-template-fork.js';

const passingSim: TemplateSimulationRunner = (files) => ({
  passed: !Object.values(files).some((v) => v.includes('BROKEN_SYNTAX')),
  receiptDigest: computeFilesDigest(files).slice(0, 16),
  simEngineVersion: 'sim-2.0',
  summary: 'ok',
});

function makeTemplate(version: string, files: Record<string, string>, passed = true): SharedTemplateSnapshot {
  return {
    templateId: 'tpl-booking-studio',
    version,
    sourceAuthor: 'author-studio',
    files,
    simulationReceipt: {
      passed,
      receiptDigest: `rcpt-${version}`,
      simEngineVersion: 'sim-2.0',
      summary: passed ? 'verified' : 'failed',
    },
  };
}

describe('APP-TEMPLATE-FORK-UPDATE (0.4.19): template fork + try-change update proposals', () => {
  test('fork strips source data/.env, blocks embedded secrets/canaries, records origin, and runs initial simulation', () => {
    const templateV1 = makeTemplate('1.0.0', {
      'app.yaml': 'name: booking\nversion: 1\n',
      'index.html': '<h1>Booking</h1>',
      '.env.local': 'API_TOKEN=should-never-copy',
      'data/customers.json': '[{"email":"source@example.com"}]',
      'db/app.sqlite': 'binary-data',
    });

    const forked = forkTemplateToApp({
      template: templateV1,
      appSlug: 'my-studio-booking',
      ownerId: 'user-a',
      runSimulation: passingSim,
      now: '2026-12-01T10:00:00Z',
    });

    expect(forked.ok).toBe(true);
    expect(forked.strippedSourceDataPaths).toEqual(['.env.local', 'data/customers.json', 'db/app.sqlite']);
    expect(Object.keys(forked.app!.files)).toEqual(['app.yaml', 'index.html']);
    expect(forked.app!.origin.templateId).toBe('tpl-booking-studio');
    expect(forked.app!.origin.originVersion).toBe('1.0.0');
    expect(forked.app!.initialSimulationReceipt.passed).toBe(true);
    expect(forked.app!.history).toHaveLength(1);

    // Embedded secret in code file is hard-blocked
    const leakyTemplate = makeTemplate('1.0.1', {
      'app.yaml': 'name: booking\n',
      'client.ts': 'const token = "ELN-CANARY-ABC12345";',
    });
    const blocked = forkTemplateToApp({
      template: leakyTemplate,
      appSlug: 'blocked-app',
      ownerId: 'user-a',
      runSimulation: passingSim,
    });
    expect(blocked.ok).toBe(false);
    expect(blocked.reason).toBe('secret-leak-blocked');
    expect(blocked.secretViolations[0]?.reason).toBe('canary-hit');
  });

  test('upstream update creates try-change proposal via 3-way smart merge without auto-apply; user applies or discards', () => {
    const v1 = makeTemplate('1.0.0', {
      'app.yaml': 'name: booking\nmode: simple\n',
      'theme.css': 'body { color: #111; }',
      'booking.ts': 'export const slotMinutes = 30;',
    });
    const forked = forkTemplateToApp({
      template: v1,
      appSlug: 'my-booking',
      ownerId: 'user-b',
      runSimulation: passingSim,
    }).app!;

    // User customizes theme.css locally; upstream fixes booking.ts and adds help.md
    const customizedApp = {
      ...forked,
      files: {
        ...forked.files,
        'theme.css': 'body { color: #0a5; } /* user custom */',
      },
    };
    const v2 = makeTemplate('1.1.0', {
      'app.yaml': 'name: booking\nmode: simple\n',
      'theme.css': 'body { color: #111; }',
      'booking.ts': 'export const slotMinutes = 45; // upstream fix',
      'help.md': '# Guide',
    });

    const proposal = proposeTemplateUpdate({
      app: customizedApp,
      upstream: v2,
      runSimulation: passingSim,
    });

    expect(proposal.autoApplied).toBe(false);
    expect(proposal.status).toBe('ready_for_review');
    expect(proposal.canApply).toBe(true);
    expect(proposal.conflicts).toEqual([]);
    expect(proposal.autoMergedPaths).toEqual(['booking.ts', 'help.md']);
    expect(proposal.preservedLocalPaths).toEqual(['theme.css']);
    expect(proposal.candidateFiles['theme.css']).toContain('user custom');
    expect(proposal.candidateFiles['booking.ts']).toContain('upstream fix');
    // Original app is untouched before explicit apply
    expect(customizedApp.origin.originVersion).toBe('1.0.0');

    // Discard leaves app untouched
    const discarded = discardTemplateUpdateProposal({ app: customizedApp, proposal });
    expect(discarded.proposal.status).toBe('discarded');
    expect(discarded.app.files).toEqual(customizedApp.files);
    expect(discarded.app.origin.originVersion).toBe('1.0.0');

    // Explicit apply advances revision, updates originVersion, and appends audit history
    const applied = applyTemplateUpdateProposal({
      app: customizedApp,
      proposal,
      approvedBy: 'user-b',
      now: '2026-12-01T11:00:00Z',
    });
    expect(applied.ok).toBe(true);
    expect(applied.app.revision).toBe(2);
    expect(applied.app.origin.originVersion).toBe('1.1.0');
    expect(applied.app.files['theme.css']).toContain('user custom');
    expect(applied.app.files['booking.ts']).toContain('upstream fix');
    expect(applied.app.history).toHaveLength(2);

    // Stale drift rejection if local files changed after proposal creation
    const driftedApp = { ...customizedApp, files: { ...customizedApp.files, 'extra.txt': 'changed' } };
    const driftBlocked = applyTemplateUpdateProposal({
      app: driftedApp,
      proposal,
      approvedBy: 'user-b',
    });
    expect(driftBlocked.ok).toBe(false);
    expect(driftBlocked.reason).toBe('local-drift-detected');
  });

  test('conflicting edits require explicit two-version choice and simulation must pass before apply', () => {
    const v1 = makeTemplate('1.0.0', { 'booking.ts': 'export const title = "v1";' });
    const forked = forkTemplateToApp({
      template: v1,
      appSlug: 'conflict-app',
      ownerId: 'user-c',
      runSimulation: passingSim,
    }).app!;

    const localApp = { ...forked, files: { 'booking.ts': 'export const title = "local-brand";' } };
    const v2 = makeTemplate('2.0.0', { 'booking.ts': 'export const title = "upstream-v2";' });

    const conflicted = proposeTemplateUpdate({ app: localApp, upstream: v2, runSimulation: passingSim });
    expect(conflicted.status).toBe('needs_conflict_choice');
    expect(conflicted.canApply).toBe(false);
    expect(conflicted.conflicts).toHaveLength(1);

    // Cannot apply while conflict is unresolved
    expect(applyTemplateUpdateProposal({ app: localApp, proposal: conflicted, approvedBy: 'user-c' }).reason).toBe(
      'unresolved-conflicts',
    );

    // Resolve by choosing upstream -> simulation passes -> ready_for_review -> apply succeeds
    const resolved = resolveTemplateUpdateConflicts({
      proposal: conflicted,
      choices: { 'booking.ts': 'take_upstream' },
      runSimulation: passingSim,
    });
    expect(resolved.status).toBe('ready_for_review');
    expect(resolved.canApply).toBe(true);
    const applied = applyTemplateUpdateProposal({ app: localApp, proposal: resolved, approvedBy: 'user-c' });
    expect(applied.ok).toBe(true);
    expect(applied.app.files['booking.ts']).toBe('export const title = "upstream-v2";');

    // Upstream breaking simulation cannot be applied
    const brokenV3 = makeTemplate('3.0.0', { 'booking.ts': 'BROKEN_SYNTAX' });
    const failedProposal = proposeTemplateUpdate({ app: applied.app, upstream: brokenV3, runSimulation: passingSim });
    expect(failedProposal.status).toBe('simulation_failed');
    expect(failedProposal.canApply).toBe(false);
  });

  test('stale simulation receipt flags template as 다시 확인 필요 and alerts source author', () => {
    const v1 = makeTemplate('1.0.0', { 'app.yaml': 'name: booking' });
    expect(evaluateTemplateFreshness(v1, 'sim-2.0').status).toBe('fresh');

    const stale = evaluateTemplateFreshness(v1, 'sim-2.1');
    expect(stale.status).toBe('needs_recheck');
    expect(stale.badgeLabel).toBe('다시 확인 필요');
    expect(stale.notifyAuthor).toBe('author-studio');
  });
});
