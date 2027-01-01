// The real retention apply path must not delete against a potentially stale plan.
import { collectFeedReferences, collectRecentPartReferences, planPartRetention, planReleaseRetention, runRetention, type ObservationState } from '../../../../scripts/release-loop/release-retention.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-48096-PROOF', title: 'Retention refuses unsafe deletion',
  async run(ctx) {
    const files: Record<string, string> = {
      'pointer.json': JSON.stringify({ v: 1, channels: { stable: { version: '0.4.6', linux: { version: '0.4.5' } } } }),
      'stable/win-x64/latest.yml': 'version: 0.4.1\n',
      'stable/mac-arm64/latest-mac.yml': 'version: 0.4.2\n',
    };
    const get = async (path: string) => new Response(files[path] ?? '', { status: path in files ? 200 : 404 });
    const paths = Object.keys(files).map(path => `feed/${path}`);
    const required = ['stable/win-x64/latest.yml', 'stable/mac-arm64/latest-mac.yml'];
    const refs = await collectFeedReferences(paths, 'feed/', required, get);
    if (JSON.stringify([...refs].sort()) !== JSON.stringify(['0.4.1', '0.4.2', '0.4.5', '0.4.6'])) return simWorldFailure('feed reference versions missing');
    let rejected = false;
    try { await collectFeedReferences(paths, 'feed/', required, async path => path.endsWith('latest.yml') ? new Response('', { status: 503 }) : get(path)); } catch { rejected = true; }
    if (!rejected) return simWorldFailure('unreadable updater manifest did not refuse');
    const recent = await collectRecentPartReferences({ sequence: 2, parts: [{ sha256: 'c'.repeat(64) }] }, 2,
      async path => path === 'history/manifest-1.json' ? JSON.stringify({ sequence: 1, parts: [{ sha256: 'a'.repeat(64) }, { sha256: 'b'.repeat(64) }] }) : null,
      text => JSON.parse(text));
    const partPlan = planPartRetention(['a', 'b', 'c', 'd'].map(c => ({ name: `feed/doctor-remedy/${c.repeat(64)}-part`, updated: '2020-01-01T00:00:00Z' })), recent,
      { keepReleases: 2, orphanGraceMs: 604800000, receiptsPrefix: 'receipts/' }, Date.parse('2026-12-19T00:00:00Z'), 'feed/doctor-remedy/', 'manifest.json');
    if (JSON.stringify(partPlan.decisions.map(d => d.action)) !== JSON.stringify(['keep', 'keep', 'keep', 'grace'])) return simWorldFailure('recent release parts were not all protected');
    let missing = false;
    try { await collectRecentPartReferences({ sequence: 2, parts: [{ sha256: 'c'.repeat(64) }] }, 2, async () => null, text => JSON.parse(text)); } catch { missing = true; }
    if (!missing) return simWorldFailure('missing part history was accepted');
    const objects = ['0.4.1', '0.4.2', '0.4.3', '0.4.4', '0.4.5', '0.4.6'].map(v => ({ name: `releases/${v}/setup.exe`, updated: '2020-01-01T00:00:00Z' }));
    const plan = planReleaseRetention(objects, new Set(['0.4.6']), { keepReleases: 5, orphanGraceMs: 604800000, receiptsPrefix: 'receipts/' }, Date.parse('2026-12-19T00:00:00Z'));
    const removed: string[] = [];
    let state: ObservationState | null = null;
    let generation = 0;
    const io = { remove: async (name: string) => { removed.push(name); }, writeReceipt: async () => {}, observations: {
      read: async () => ({ state, generation: String(generation) }),
      write: async (_scope: string, next: ObservationState, expected: string) => { if (expected !== String(generation)) throw new Error('conflict'); state = next; generation++; },
    } };
    const first = await runRetention(plan, io, true, new Date('2026-12-19T00:00:00Z'), 'receipts/', 604800000);
    if (!first.grace.includes('releases/0.4.1/setup.exe')) return simWorldFailure('old orphan skipped its first observation grace');
    const before = await runRetention(plan, io, false, new Date('2026-12-25T23:59:59.999Z'), 'receipts/', 604800000);
    if (before.deleted.length !== 0) return simWorldFailure('orphan expired before seven days');
    const receipt = await runRetention(plan, io, true, new Date('2026-12-26T00:00:00Z'), 'receipts/', 604800000);
    ctx.recorder.event('retention.apply', { removed, refused: receipt.refused });
    if (removed.length !== 0 || receipt.refused !== 'unsafe deletion: retention and publication are not coordinated') return simWorldFailure('unsafe retention apply deleted or failed to refuse');
    return { ok: true };
  },
}];
