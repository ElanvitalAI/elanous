import { describe, expect, it } from 'bun:test';
import {
  CHAT_CARD_REGISTRY, CHAT_CARD_STRINGS, DASHBOARD_PRESETS, chatCardKindOfFence, chatCardLabel, formatChatCard, parseChatCards,
  resolveCardProfile, validateChatCard, type ChatCard,
} from './chat-card';
import { buildPrStatusCard, githubAdapter, landTrainAdapter, redactReason, type Run } from './pr-status-adapters';
import { VIEW_REGISTRY, graphRunFromRelease, viewOpenErrors, viewTabKey } from './view-contract';

const SHA = '0123456789abcdef0123456789abcdef01234567';
const GH = {
  number: 42, title: 'Add a thing', url: 'https://github.com/acme/app/pull/42', state: 'OPEN', isDraft: false,
  headRefOid: SHA, headRefName: 'feat/thing', reviewDecision: 'REVIEW_REQUIRED', mergeable: 'MERGEABLE',
  statusCheckRollup: [{ status: 'COMPLETED', conclusion: 'SUCCESS' }, { status: 'IN_PROGRESS', conclusion: '' }],
};
/** A fake runner: argv joined → stdout (or a thrown error). */
const fake = (table: Record<string, string | Error>): Run & { calls: string[][] } => {
  const calls: string[][] = [];
  const run = (async (argv: string[]) => {
    calls.push(argv);
    const key = Object.keys(table).find(k => argv.join(' ').startsWith(k));
    const v = key === undefined ? new Error(`no such command: ${argv[0]}`) : table[key]!;
    if (v instanceof Error) throw v;
    return v;
  }) as Run & { calls: string[][] };
  run.calls = calls;
  return run;
};
const at = () => new Date('2026-12-09T08:50:00Z');

describe('chat-card@1 registry', () => {
  it('declares the existing cards and pr-status · every label is an i18n key with en and ko', () => {
    expect(CHAT_CARD_REGISTRY.map(d => d.kind)).toEqual(expect.arrayContaining(['decision', 'harness-ask', 'sheet', 'html', 'status-list', 'pr-status', 'health-summary']));
    for (const d of CHAT_CARD_REGISTRY) {
      for (const key of [d.title, ...d.fields.map(f => f.label)]) expect(CHAT_CARD_STRINGS[key]).toBeDefined();
      expect(d.views.length).toBeGreaterThan(0);
    }
    expect(chatCardKindOfFence('csv')?.kind).toBe('sheet');
    expect(chatCardKindOfFence('decision')?.kind).toBe('decision');
    expect(chatCardLabel('stage.queue', 'ko-KR')).toBe('대기열');
    expect(chatCardLabel('stage.queue', 'fr')).toBe('Queue');
  });

  it('a role profile resolves to known kinds and names the rest (never guesses)', () => {
    expect(resolveCardProfile(['pr-status', 'merge-rate', 'decision', 'nope'])).toMatchObject({ unknown: ['nope'] });
    expect(resolveCardProfile(['pr-status', 'pr-status']).kinds).toHaveLength(1);
  });

  it('dashboard presets: health summary pinned first · every widget a known kind with a view it declares', () => {
    for (const preset of Object.values(DASHBOARD_PRESETS)) {
      expect(preset.widgets[0]).toMatchObject({ kind: 'health-summary', placement: { pinned: true } });
      for (const w of preset.widgets) {
        const d = CHAT_CARD_REGISTRY.find(k => k.kind === w.kind)!;
        expect(d).toBeDefined();
        expect(d.views).toContain(w.placement.view!);
      }
    }
  });
});

describe('pr-status adapters (fake runners)', () => {
  it('GitHub alone: stage chips from review/checks/merge · queue «not used» · card validates and round-trips the fence', async () => {
    const run = fake({ 'gh pr view 42': JSON.stringify(GH) });
    const card = (await buildPrStatusCard(42, [githubAdapter(run)], at))!;
    expect(card.data.stages).toEqual([
      { id: 'review', state: 'pending' }, { id: 'checks', state: 'pending', detail: '1/2' }, { id: 'queue', state: 'skip' }, { id: 'merge', state: 'pending' },
    ]);
    expect(card.source).toEqual({ adapters: ['github'], at: '2026-12-09T08:50:00.000Z' });
    expect(card.actions.map(a => a.id)).toEqual(['open-pr', 'open-checks']);
    expect(validateChatCard(card)).toMatchObject({ ok: true });
    expect(parseChatCards(`Here:\n${formatChatCard(card)}\nDone.`)).toEqual([card as unknown as ChatCard]);
    expect(run.calls[0]).toEqual(['gh', 'pr', 'view', '42', '--json', expect.stringContaining('statusCheckRollup')]);
  });

  it('land-train add-on overlays pregate receipt · review · queue from pr-card@1', async () => {
    const run = fake({
      'gh pr view 42': JSON.stringify(GH),
      'eln pr card 42': JSON.stringify({ card: 'pr-card@1', pr: 42, h: SHA.slice(0, 12), next: 'waits for a train slot',
        receipt: { s: 'GREEN' }, review: { s: 'PASS', round: 2 }, train: { s: 'boarded', cls: null } }),
    });
    const card = (await buildPrStatusCard(42, [githubAdapter(run), landTrainAdapter(run)], at))!;
    expect(card.data.stages).toEqual([
      { id: 'review', state: 'pass', detail: 'round 2' }, { id: 'checks', state: 'pass', detail: 'pregate GREEN' },
      { id: 'queue', state: 'pending', detail: 'boarded' }, { id: 'merge', state: 'pending' },
    ]);
    expect(card.data.note).toBe('waits for a train slot');
    expect(card.source.adapters).toEqual(['github', 'land-train']);
    expect(validateChatCard(card)).toMatchObject({ ok: true });
  });

  it('without the pr-card door the land ledger row is read · a stale head row is ignored', async () => {
    const status = { latest: [{ pr: 42, head: SHA, event: 'refused', cls: 'review-required', why: 'needs a review' }, { pr: 7, head: 'f'.repeat(40), event: 'landed' }] };
    const run = fake({ 'gh pr view 42': JSON.stringify(GH), 'eln land graph status': JSON.stringify(status) });
    const card = (await buildPrStatusCard(42, [githubAdapter(run), landTrainAdapter(run)], at))!;
    expect(card.data.stages[2]).toEqual({ id: 'queue', state: 'blocked', detail: 'refused · review-required' });
    const stale = fake({ 'gh pr view 42': JSON.stringify(GH), 'eln land graph status': JSON.stringify({ latest: [{ pr: 42, head: 'a'.repeat(40), event: 'refused' }] }) });
    const card2 = (await buildPrStatusCard(42, [githubAdapter(stale), landTrainAdapter(stale)], at))!;
    expect(card2.data.stages[2]).toEqual({ id: 'queue', state: 'skip' });
    expect(card2.source.adapters).toEqual(['github']);
  });

  it('a failing add-on degrades (token masked) · a failing base gives no card', async () => {
    const run = fake({ 'gh pr view 42': JSON.stringify(GH), 'eln': new Error('boom ghp_abcdefghijklmnopqrstuvwxyz123456\nstack') });
    const card = (await buildPrStatusCard(42, [githubAdapter(run), landTrainAdapter(run)], at))!;
    expect(card.source.degraded).toEqual([{ adapter: 'land-train', reason: 'boom ***' }]);
    expect(JSON.stringify(card)).not.toContain('ghp_');
    expect(await buildPrStatusCard(42, [githubAdapter(fake({}))], at)).toBeNull();
    expect(redactReason(new Error('x github_pat_ABCDEFGHIJKLMNOPQRSTUVWX'))).toBe('x ***');
  });

  it('merged / conflict / draft and failed checks map to chips', async () => {
    const one = async (over: object) => (await buildPrStatusCard(42, [githubAdapter(fake({ 'gh pr view 42': JSON.stringify({ ...GH, ...over }) }))], at))!.data;
    expect((await one({ state: 'MERGED' })).stages[3]).toEqual({ id: 'merge', state: 'pass' });
    expect((await one({ mergeable: 'CONFLICTING' })).stages[3]).toEqual({ id: 'merge', state: 'blocked', detail: 'conflict' });
    expect((await one({ isDraft: true })).state).toBe('draft');
    expect((await one({ statusCheckRollup: [{ status: 'COMPLETED', conclusion: 'FAILURE' }] })).stages[1]).toEqual({ id: 'checks', state: 'fail', detail: '0/1' });
    expect((await one({ reviewDecision: 'APPROVED', statusCheckRollup: [] })).stages.slice(0, 2)).toEqual([{ id: 'review', state: 'pass' }, { id: 'checks', state: 'none' }]);
  });
});

describe('validation edges', () => {
  const base = async () => (await buildPrStatusCard(42, [githubAdapter(fake({ 'gh pr view 42': JSON.stringify(GH) }))], at))!;
  it('refuses unknown kinds/adapters · non-http open actions · wrong stage order · bad placement', async () => {
    const c = await base();
    expect(validateChatCard({ ...c, kind: 'nope' })).toMatchObject({ ok: false });
    expect(validateChatCard({ ...c, source: { ...c.source, adapters: ['mystery'] } })).toMatchObject({ ok: false, errors: ['source.adapters'] });
    expect(validateChatCard({ ...c, actions: [{ id: 'x', kind: 'open', label: 'action.open-pr', href: 'javascript:alert(1)' }] })).toMatchObject({ ok: false, errors: ['actions'] });
    expect(validateChatCard({ ...c, data: { ...c.data, stages: [...c.data.stages].reverse() } })).toMatchObject({ ok: false, errors: ['data.stages'] });
    expect(validateChatCard({ ...c, placement: { zone: 'dashboard', view: 'status-chips', refreshSec: 5 } })).toMatchObject({ ok: false, errors: ['placement.refreshSec'] });
    expect(validateChatCard({ ...c, placement: { zone: 'dashboard', view: 'status-chips', refreshSec: 60, linkGroup: 'A' } })).toMatchObject({ ok: true });
    expect(validateChatCard({ ...c, placement: { zone: 'dashboard', linkGroup: 'Bad Group!' } })).toMatchObject({ ok: false, errors: ['placement.linkGroup'] });
    expect(validateChatCard({ ...c, kind: 'decision', source: { adapters: ['decisions-ledger'], at: 'x' }, actions: [], placement: { zone: 'dashboard' } }))
      .toMatchObject({ ok: false, errors: expect.arrayContaining(['placement.zone: chat-only kind']) });
    expect(parseChatCards('```chat-card\n{not json}\n```')).toEqual([]);
  });
});

describe('view@1 · widget → tab', () => {
  const PLAN = { version: '0.4.11', steps: [
    { id: 'cut', phase: 'L-1', needs: [], expectMin: 2 }, { id: 'cut-push', phase: 'L-1', needs: ['cut'] }, { id: 'pregate', phase: 'L-2', needs: ['cut-push'] },
    { id: 'prepare', phase: 'L-4', needs: ['cut'] }, { id: 'publish', phase: 'L-5', needs: ['prepare', 'pregate'] },
  ] };
  it('release plan ⊕ status → graph-run nodes/edges · current = running node · failed node drills to its log · no command text', () => {
    const v = graphRunFromRelease(PLAN, { version: '0.4.11', runId: '0.4.11', mode: 'live', done: false, rows: [
      { step: 'cut', status: 'done', graphAt: '2026-12-09T19:00:00Z', relActual: '2026-12-09T19:03:00Z', deltaMin: 3, warnings: 2 },
      { step: 'cut-push', status: 'done' }, { step: 'pregate', status: 'running' }, { step: 'prepare', status: 'failed' },
    ] });
    expect(v.edges).toContainEqual(['cut', 'cut-push']);
    expect(v.current).toEqual(['pregate']);
    expect(v.progress).toEqual({ done: 2, total: 5 });
    expect(v.nodes[0]).toMatchObject({ id: 'cut', state: 'done', durationMin: 3, lastLine: 'Δ 3 min · 2 warning(s)', group: 'L-1' });
    expect(v.nodes.find(n => n.id === 'prepare')).toMatchObject({ state: 'failed', logRef: 'eln release graph status 0.4.11' });
    expect(v.nodes.find(n => n.id === 'publish')?.state).toBe('waiting');
    expect(graphRunFromRelease(PLAN, null).current).toEqual(['cut']);
  });
  it('opens: known view + required params · tab key is order-free (focus, not a second tab)', async () => {
    const c = (await buildPrStatusCard(42, [githubAdapter(fake({ 'gh pr view 42': JSON.stringify(GH) }))], at))!;
    expect(validateChatCard({ ...c, opens: { view: 'graph-run', params: { graph: 'release', run: '0.4.11' } } })).toMatchObject({ ok: true });
    expect(validateChatCard({ ...c, opens: { view: 'graph-run', params: { graph: 'release' } } })).toMatchObject({ ok: false, errors: ['opens.params: run'] });
    expect(validateChatCard({ ...c, opens: { view: 'nope', params: {} } })).toMatchObject({ ok: false, errors: ['opens.view'] });
    expect(viewTabKey({ view: 'graph-run', params: { run: '1', graph: 'land' } })).toBe(viewTabKey({ view: 'graph-run', params: { graph: 'land', run: '1' } }));
    for (const w of Object.values(DASHBOARD_PRESETS).flatMap(p => p.widgets)) if (w.opens) expect(viewOpenErrors(w.opens)).toEqual([]);
    for (const v of VIEW_REGISTRY) expect(CHAT_CARD_STRINGS[v.title]).toBeDefined();
    expect(viewOpenErrors({ view: 'stock', params: { tickers: ['005930.KO'], timeframe: '1d' } })).toEqual([]);
    expect(viewOpenErrors({ view: 'stock', params: { timeframe: '1d' } })).toEqual(['opens.params: tickers']);
  });
});
