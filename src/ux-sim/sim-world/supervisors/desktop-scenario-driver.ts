// Exercise the shipped fleet dispatch and ledger with fake device transport; this is not real-PC evidence.
import { join } from 'node:path';
import { desktopAtCut, readLedger, type FlowReceipt } from '../../../land-graph/desktop-scenario-suite.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-SCENARIO-DRIVER',
  title: 'Desktop device requests and transport loss',
  async run(ctx) {
    const facts = [{ host: 'fake-win', tags: ['capability:desktop-test-win'], health: 'healthy' as const,
      hq: false, paid: false, paidApproved: false }];
    const dir = join(ctx.universeRoot, 'desktop');
    const seen: string[] = [];
    await desktopAtCut('abc1234', dir, facts, async (host, req) => {
      seen.push(`${host}/${req.os}/${req.flow}/${req.step.id}`);
      return { ok: req.flow !== 'press-icon-while-open', frame: 'device-frame' };
    });
    const rows = readLedger(dir).filter((r): r is FlowReceipt => r.kind === 'flow-receipt' && r.os === 'win32');
    const values = ['first-run-korean-name', 'press-icon-while-open'].map(flow => rows.find(r => r.flow === flow)?.result);
    if (JSON.stringify(values) !== JSON.stringify(['pass', 'fail'])) return simWorldFailure(`device results: ${JSON.stringify(values)} != ["pass","fail"]`);
    if (!seen.some(s => s.startsWith('fake-win/win32/first-run-korean-name/')) || !seen.some(s => s.startsWith('fake-win/win32/press-icon-while-open/'))) return simWorldFailure('device did not receive both flow requests');
    const lostDir = join(ctx.universeRoot, 'lost');
    let attempts = 0;
    await desktopAtCut('abc1234', lostDir, facts, async () => { attempts++; throw Error('transport lost'); });
    const lost = readLedger(lostDir).filter((r): r is FlowReceipt => r.kind === 'flow-receipt' && r.os === 'win32');
    if (attempts !== 1 || lost.length !== 10 || lost.some(r => r.result !== 'missing')) return simWorldFailure(`transport loss: attempts=${attempts}, results=${JSON.stringify(lost.map(r => r.result))}; expected one attempt and ten missing`);
    ctx.recorder.event('simkit.metric', { tasks: 2, completed: 2, hints: 0 });
    return { ok: true };
  },
}];
