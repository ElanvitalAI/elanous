// Done-when: Every step receipt in the ledger shows as one row in the desktop drawer's «Steps so far», newest first, with
//   Brain · Cost · Time chips that equal the receipt (brain id · costUsd · ms), and nothing that is not a receipt.
// Done-when: Edges keep that equality — a failed step · a retried step · a skipped (declined) step · receipts appended out of
//   time order · a receipt that arrives after the list was asked for (the stale reply never overwrites the newer list) ·
//   a torn ledger line · a screenshot whose file is gone · more receipts than timeline_limit with an old one appended last.
// Real: WorldDrawer (desktop) · WorldBridge · StepLedger · world-drawer.html + world-panel.js. Fake: only the navigation
// boundary (src/ux-sim/world-panel-dom.ts) and the MCP/CLI ports. No shadow mode.
import { appendFileSync, mkdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { WorldDrawer } from '../../../../apps/desktop/src/browser-world-drawer.js';
import type { WorldPorts } from '../../../browser-world/bridge.js';
import type { StepReceipt } from '../../../browser-world/receipts.js';
import { mountWorldPanel, type WorldPanelRow } from '../../world-panel-dom.js';
import type { SimWorldScenario } from '../types.js';

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR1sAAAAASUVORK5CYII=';
const base = { surface: 'desktop', kind: 'read', url: 'https://example.com/', title: 'Search', input: '', status: 'ok', result: 'Ready' } as const;

/** The rig: a real desktop drawer over a temp config dir + the real panel page in a DOM. */
function stepChipsRig(configDir: string) {
  const ports: WorldPorts = {
    listTools: async () => [],
    callTool: async () => ({ ok: true, text: '' }),
    runCli: async () => ({ ok: true, text: 'started' }),
    runLocal: async () => ({ ok: true, text: '' }),
  };
  const drawer = new WorldDrawer({
    home: configDir, log: () => undefined, daemonBaseUrl: () => null, ports, configDir,
    host: {
      screenshotThumbnail: (png) => `data:image/png;base64,${png.toString('base64')}`,
      pageContext: async () => ({ url: 'https://example.com/', title: 'Search', selection: 'q' }),
      appendToChat: async () => true,
    },
  });
  const panel = mountWorldPanel({ handle: (target) => drawer.handle(target) });
  return { drawer, panel };
}

/** What the chips must say, computed from the receipt alone (independent of the panel code). */
function expectedRow(r: StepReceipt): Pick<WorldPanelRow, 'id' | 'chips'> {
  const brain = r.brain && 'id' in r.brain ? r.brain.id : '—';
  const cost = typeof r.costUsd === 'number' && Number.isFinite(r.costUsd) ? `$${r.costUsd}` : '—';
  return { id: r.id, chips: [`Brain: ${brain}`, `Cost: ${cost}`, `Time: ${r.ms} ms`] };
}
/** Receipts newest first by their own time (ties keep the newest-appended first). */
const byTime = (rs: StepReceipt[]) => [...rs].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-BROWSER-STEP-CHIPS',
  title: 'Desktop drawer step chips equal the step receipts — failed · retry · skipped · out of order · late',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('desktop.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const configDir = join(ctx.universeRoot, 'step-chips');
    mkdirSync(configDir, { recursive: true });
    const { drawer, panel } = stepChipsRig(configDir);
    const ledger = drawer.bridge.ledger;
    const shown = () => panel.rows().map(({ id, chips }) => ({ id, chips }));
    const truth = () => byTime(ledger.list()).slice(0, drawer.policy.desktop.timelineLimit).map(expectedRow);
    try {
      // 1. Happy path — open · search (brain + cost) · screenshot: count, order and chips equal the receipts.
      ledger.record({ ...base, action: 'open', ms: 120, costUsd: 0 });
      ledger.record({ ...base, action: 'search', ms: 473, costUsd: 0.0023, brain: { id: 'research', model: 'test-model', why: 'Search' } });
      drawer.recordAgentAction('screenshot', {}, { ok: true, result: { dataB64: PNG } }, 64);
      await panel.openTimeline();
      check('happy path: rows == receipts (count · order · chips)', shown(), truth());
      const shotRow = panel.rows()[0]!;
      check('happy path: screenshot thumbnail on its own row', { action: shotRow.line.includes('screenshot'), thumb: shotRow.thumbnail }, { action: true, thumb: `data:image/png;base64,${PNG}` });

      // 2. Failed step — status «failed» in the line, chips still from the receipt.
      drawer.recordAgentAction('click', { selector: '#buy' }, { ok: false, code: 'timeout', error: 'element not found' }, 3010);
      await panel.worldRefresh();
      const failed = panel.rows()[0]!;
      check('failed step: line and chips', { failed: failed.line.includes('click · failed — element not found'), chips: failed.chips },
        { failed: true, chips: ['Brain: —', 'Cost: —', 'Time: 3010 ms'] });
      check('failed step: rows == receipts', shown(), truth());

      // 3. Retry — the same click again, ok: two rows, two receipts, the retry on top.
      drawer.recordAgentAction('click', { selector: '#buy' }, { ok: true, result: {} }, 210);
      await panel.worldRefresh();
      const [retry, first] = panel.rows();
      check('retry: both attempts kept, retry newest', { top: retry!.line.includes('click · ok'), next: first!.line.includes('click · failed'), distinct: retry!.id !== first!.id },
        { top: true, next: true, distinct: true });
      check('retry: rows == receipts', shown(), truth());

      // 4. Skipped — a card-consent verb waits, the person declines: the waiting and the declined receipts both show, 0 ms.
      const waiting = await drawer.bridge.run({ verb: 'implement', ctx: { url: 'https://example.com/', title: 'Search', input: 'fix it' } });
      const cardId = (waiting as { card?: { id: string } }).card?.id ?? '';
      await drawer.bridge.decide(cardId, 'decline', 'desktop');
      await panel.worldRefresh();
      const [declined, wait] = panel.rows();
      check('skipped: declined + waiting rows', { declined: declined!.line.includes('implement · declined'), waiting: wait!.line.includes('implement · waiting'), chips: declined!.chips },
        { declined: true, waiting: true, chips: ['Brain: —', 'Cost: —', 'Time: 0 ms'] });
      check('skipped: rows == receipts', shown(), truth());

      // 5. Out of order — a receipt written by another surface lands in the file after newer ones, with an older time.
      const lineFile = join(ledger.dir, drawer.policy.receipts.ledger);
      const oldest = Date.parse(ledger.list().at(-1)!.at) - 60_000;
      const late: StepReceipt = { ...base, surface: 'companion', id: 's-sim-out-of-order', run: 'r-sim', at: new Date(oldest).toISOString(), action: 'navigate', ms: 55, costUsd: 0.01 };
      appendFileSync(lineFile, `${JSON.stringify(late)}\n`);
      await panel.worldRefresh();
      const ids = panel.rows().map((r) => r.id);
      check('out of order: placed by its own time (last), not by append order', { last: ids.at(-1), first: ids[0] === late.id }, { last: late.id, first: false });
      check('out of order: rows == receipts', shown(), truth());

      // 6. Late — the list is asked for, a receipt arrives meanwhile, the desktop refreshes; the first (stale) reply comes last.
      const release = panel.hold('steps');
      void panel.refreshSteps();
      const lateReceipt = ledger.record({ ...base, action: 'extract', ms: 9, costUsd: 0.5, brain: { id: 'fast', model: 'm', why: 'x' } });
      await panel.worldRefresh();
      await release();
      check('late receipt: shown, stale reply ignored', { top: panel.rows()[0]?.id, count: panel.rows().length }, { top: lateReceipt.id, count: ledger.list().length });
      check('late receipt: rows == receipts', shown(), truth());

      // 7. Torn line — a half-written line is skipped by the ledger and by the chips alike.
      appendFileSync(lineFile, '{"id":"s-torn","at":"2026-');
      await panel.worldRefresh();
      check('torn line: no row for it, rows == receipts', { torn: panel.rows().some((r) => r.id === 's-torn'), rows: shown() }, { torn: false, rows: truth() });

      // 8. Screenshot gone — the row and chips stay, the thumbnail goes.
      const shot = ledger.list().find((r) => r.shot)!;
      unlinkSync(shot.shot!);
      await panel.worldRefresh();
      const gone = panel.rows().find((r) => r.id === shot.id)!;
      check('screenshot gone: row stays without thumbnail', { thumb: gone.thumbnail, chips: gone.chips }, { thumb: null, chips: expectedRow(shot).chips });

      // 9. Past the limit — fill beyond timeline_limit, then an old receipt is appended last: the newest steps keep their place.
      const limit = drawer.policy.desktop.timelineLimit;
      while (ledger.list().length < limit + 5) ledger.record({ ...base, action: 'search', ms: 1 });
      const newest = ledger.list()[0]!;
      appendFileSync(lineFile, `${JSON.stringify({ ...late, id: 's-sim-old-append', at: new Date(oldest - 60_000).toISOString() })}\n`);
      await panel.worldRefresh();
      const ids9 = panel.rows().map((r) => r.id);
      check('past the limit: newest kept, old append cut, rows == receipts', { count: ids9.length, newest: ids9.includes(newest.id), old: ids9.includes('s-sim-old-append'), rows: shown() },
        { count: limit, newest: true, old: false, rows: truth() });
    } finally {
      panel.close();
    }
    if (failures.length) return { ok: false, diff: failures.join('\n'), reason: failures[0] };
    return { ok: true };
  },
}];
