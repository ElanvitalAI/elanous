import type { SimWorldScenario } from '../types.js';
import { writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CdpClient } from '../../../browser-cdp/client.js';
import type { DecisionEntry } from '../../../decisions/decision-types.js';
import { executeClick } from '../../../harness/browser-act.js';
import { gateErrandWithCard } from '../../../work-canvas/hitl.js';
import { gateErrandAction, loadErrandPolicy } from '../../../kit/errand-autonomy/index.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-ERRAND-AUTONOMY-DIAL',
  title: 'Synthetic cart payment waits for one card, then executes only after timely approval',
  async run(ctx) {
    const failures: string[] = [];
    const policy = loadErrandPolicy();
    let payments = 0;
    let cards = 0;
    const cartDevice = join(ctx.universeRoot, 'synthetic-cart.json');
    writeFileSync(cartDevice, JSON.stringify({ payments: 0 }));
    const fakeDevice = {
      evaluate: async () => ({ x: 20, y: 30, kind: 'submit', href: null, text: 'Pay' }),
      click: async () => { payments++; writeFileSync(cartDevice, JSON.stringify({ payments })); ctx.recorder.event('cart.payment', { payments }); },
    } as unknown as CdpClient;
    const makeLedger = (choice: 'a' | 'b') => {
      let entry: DecisionEntry;
      return {
        raiseOnce(input: any) {
          cards++;
          entry = { ...input, id: `D-sim-${cards}`, status: 'decided', choice, decidedBy: { kind: 'human' },
            decidedAt: new Date().toISOString(), history: [] } as DecisionEntry;
          ctx.recorder.event('cart.card', { id: entry.id, category: entry.category, choice });
          return entry;
        },
        show() { return entry; },
      };
    };
    const action = { id: 'synthetic-cart-pay', dial: 'trust', actionKind: 'pay' };
    try { await executeClick(fakeDevice, '#pay', 'any', 'https://shop.invalid/cart', undefined, undefined, action, makeLedger('a')); }
    catch (error) { failures.push(`approval refused: ${String(error)}`); }
    if (payments !== 1 || cards !== 1) failures.push(`approval expected payment=1 card=1, got ${payments}/${cards}`);
    try { await executeClick(fakeDevice, '#pay', 'any', 'https://shop.invalid/cart', undefined, undefined, action, makeLedger('b')); failures.push('denial clicked Pay'); }
    catch { /* clean stop */ }
    if (payments !== 1 || cards !== 2 || JSON.parse(readFileSync(cartDevice, 'utf8')).payments !== 1) failures.push(`denial expected payment=1 card=2, got ${payments}/${cards}`);
    let clock = Date.parse('2026-12-07T00:00:00.000Z');
    let pending: DecisionEntry;
    const expired = await gateErrandWithCard({ ...action, title: 'Pay', reversible: false, id: 'expired-cart' }, {
      policy, now: () => new Date(clock), wait: async (ms) => { clock += ms + 60_000; },
      ledger: { raiseOnce(input: any) { pending = { ...input, id: 'D-expired', status: 'open', history: [] } as DecisionEntry; return pending; }, show() { return pending; } },
    });
    if (expired.allowed || expired.reason !== 'expired' || payments !== 1) failures.push('expired card performed payment');
    if (gateErrandAction({ dial: 'normal', actionKind: 'unknown', reversible: false }, policy) !== 'card') failures.push('unknown irreversible action bypassed card');
    if (gateErrandAction({ dial: 'normal', actionKind: 'unknown', reversible: true }, policy) !== 'proceed') failures.push('unknown reversible action did not proceed');
    if (gateErrandAction({ dial: 'trust', actionKind: 'pay', reversible: false }, policy) !== 'card') failures.push('trust payment bypassed card');
    ctx.recorder.event('simkit.metric', { tasks: 3, completed: failures.length ? 0 : 3, calls: cards });
    return failures.length ? { ok: false, diff: failures.join('; '), reason: 'errand autonomy mismatch' } : { ok: true };
  },
}];
