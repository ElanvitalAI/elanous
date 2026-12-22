import { parseHTML } from 'linkedom';
import { mountOfficeRolloutProgress, rolloutPolicy, type OfficeRolloutPorts, type RolloutSnapshot } from '../../../../apps/desktop/src/office/rollout-progress.js';
import { officeText } from '../../../../apps/desktop/src/office/i18n.js';
import type { SimWorldScenario } from '../types.js';

function fixture(count = 4) {
  const { document, Event } = parseHTML('<html><body><main></main></body></html>');
  const root = document.querySelector('main')!;
  let accept!: (s: RolloutSnapshot) => void;
  let tick!: () => void;
  let now = 10000;
  let stopped = 0;
  let rejectRetry = false;
  const retries: unknown[] = [], cards: string[] = [], receipts: string[] = [];
  const ports: OfficeRolloutPorts = {
    subscribe: (_, cb) => { accept = cb; return () => { stopped++; }; },
    retryFromStage: async input => { retries.push(input); if (rejectRetry) throw new Error('synthetic'); },
    openCard: handle => { cards.push(handle); }, openReceipt: handle => { receipts.push(handle); },
    captureUrl: () => 'blob:synthetic-capture', pcLabel: handle => handle,
    t: key => officeText('en', key),
    now: () => now, every: (_, cb) => { tick = cb; return () => { stopped++; }; },
  };
  const dispose = mountOfficeRolloutProgress(root, 'synthetic-run', ports);
  const snapshot: RolloutSnapshot = { runHandle: 'synthetic-run', revision: 1,
    rows: Array.from({ length: count }, (_, i) => ({ pcHandle: `synthetic-${i}`, stageKey: 'office.stage.doctor',
      status: i === 1 ? 'failed' : i === 2 ? 'needs-human' : 'running', startedAt: 0, updatedAt: now,
      ...(i === 1 ? { failureKey: 'office.failure.check' } : {}),
      ...(i === 2 ? { cardHandle: 'synthetic-card' } : {}), captureHandle: 'synthetic-capture' })),
  };
  return { root, Event, snapshot, accept: (s = snapshot) => accept(s), retries, cards, receipts, dispose,
    tick: (time: number) => { now = time; tick(); }, stopped: () => stopped,
    reject: () => { rejectRetry = true; } };
}
const check = (condition: unknown, message: string) => { if (!condition) throw new Error(message); };
const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
const scenes: Array<[string, (f: ReturnType<typeof fixture>) => Promise<void> | void, number?]> = [
  ['GOAL-OFFICE-ROLLOUT-PROGRESS-VIEW-PROOF', async f => {
    f.accept();
    check(f.root.querySelectorAll('[role=listitem]').length === 4, 'expected four PC rows');
    check(f.root.querySelectorAll('img').length === 4, 'last captures absent');
    check(f.root.querySelector('time')?.textContent === '10s', 'elapsed missing');
    check(f.root.querySelector('[data-i18n="office.failure.check"]'), 'failure reason absent');
    const buttons = f.root.querySelectorAll('[data-i18n="office.rollout.retry"]');
    check(buttons.length === 1, 'expected exactly one retry');
    (buttons[0] as HTMLElement).click(); await flush();
    check(JSON.stringify(f.retries) === JSON.stringify([{ runHandle: 'synthetic-run', pcHandle: 'synthetic-1', stageKey: 'office.stage.doctor', revision: 1 }]), 'retry dispatch mismatch');
    const links = f.root.querySelectorAll('a'); check(links.length === 1, 'expected one human link');
    (links[0] as HTMLElement).click(); check(f.cards[0] === 'synthetic-card', 'wrong human card');
    f.dispose(); check(f.stopped() === 2, 'subscription/timer leak');
  }],
  ['OFFICE-ROLLOUT-LEDGER-GAP', async f => {
    f.accept(); f.tick(10000 + rolloutPolicy.staleMs + 1);
    check(f.root.querySelectorAll('[data-i18n="office.rollout.stale"]').length === 4, 'silent PCs need stale badges');
    f.accept({ ...f.snapshot, revision: 0, rows: [] });
    check(f.root.querySelectorAll('[role=listitem]').length === 4, 'old revision replaced current rows');
    f.reject(); (f.root.querySelector('button') as HTMLElement).click(); await flush();
    check(f.root.querySelector('[data-i18n="office.rollout.retryFailed"]'), 'retry rejection must be visible');
    check(!(f.root.querySelector('button') as HTMLButtonElement).disabled, 'retry did not recover');
    f.dispose();
  }],
  ['OFFICE-ROLLOUT-LARGE-FINAL', f => {
    const start = performance.now(); f.accept(); const renderMs = performance.now() - start;
    // Perf observation is emitted below; deterministic bound is the mounted DOM window.
    f.root.dataset.renderMs = String(renderMs);
    const bound = Math.ceil(rolloutPolicy.viewportHeight / rolloutPolicy.rowHeight) + 2 * rolloutPolicy.overscan;
    check(f.root.querySelectorAll('[role=listitem]').length <= bound, 'list is not virtualized');
    const viewport = f.root.querySelector('[role=list]') as HTMLElement;
    viewport.scrollTop = 110 * rolloutPolicy.rowHeight; viewport.dispatchEvent(new f.Event('scroll'));
    check(f.root.querySelector('[data-pc="synthetic-110"]'), 'scroll does not expose later PCs');
    f.accept({ ...f.snapshot, revision: 2, final: { receiptHandle: 'synthetic-receipt', finishedAt: 20000 } });
    const html = f.root.innerHTML;
    f.snapshot.rows[0]!.stageKey = 'synthetic-mutated';
    f.accept({ ...f.snapshot, revision: 3, rows: [] }); f.tick(999999);
    check(f.root.innerHTML === html, 'final receipt moved after late ledger/timer events');
    (f.root.querySelector('button') as HTMLElement).click();
    check(f.receipts[0] === 'synthetic-receipt', 'final receipt is not navigable');
    f.dispose();
  }, 128],
];
export const simWorldScenarios: readonly SimWorldScenario[] = scenes.map(([id, run, count]) => ({
  id, title: id,
  async run(ctx) {
    const f = fixture(count);
    try {
      await run(f);
      ctx.recorder.event('office.rollout.render', { renderMs: Number(f.root.dataset.renderMs ?? 0), budgetMs: rolloutPolicy.renderBudgetMs });
      return { ok: true };
    } catch (error) { return { ok: false, diff: String(error) }; }
    finally { f.dispose(); }
  },
}));
