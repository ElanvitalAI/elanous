import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { createScreenLedger, runLedgeredAction, screenLedgerTrayItems, type LedgerProposal } from '../../../../apps/desktop/src/computer-use-ledger.js';
import { playLedgerEdges } from '../../../graph-v2/play/edges.js';
import { readPlay } from '../../../graph-v2/play/play.js';
import { parseScreenRecordings } from '../../../graph-v2/play/screen-recording.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COEVO-WEAVE-LEDGER-TO-NODE',
  title: 'Make Weave from one screen run and return Play robustness to that run',
  async run(ctx) {
    const runId = `screen-${ctx.engine}-${ctx.seed}`;
    const dir = join(ctx.universeRoot, runId);
    const ledger = createScreenLedger({ dir, runId });
    const proposals: LedgerProposal[] = [];
    const show = (proposal: LedgerProposal) => proposals.push(proposal);
    const empty = ledger.runRow().makeWeave;
    if (empty.enabled || !empty.reason || empty.click()) return simWorldFailure(runId, 'Empty run offered a proposal');
    const [recording] = parseScreenRecordings(readFileSync(join(import.meta.dir,
      '../../../graph-v2/play/fixtures/weave-screen-action.screen.json'), 'utf8'));
    const frame = { app: recording!.targetApp, width: 1, height: 1, pixels: new Uint8Array(4), regions: [] };
    for (const line of ['observe', 'click 1 1 # Send', 'key Delete', 'click 2 2 # Approve installation', 'type private-value']) {
      const masked = line.startsWith('type');
      await runLedgeredAction(ledger, { line, reason: 'private-value', frame: masked ? { ...frame,
        regions: [{ kind: 'field', role: 'password', rect: [0, 0, 1, 1] }] } : frame }, async () => 'done');
    }
    const button = screenLedgerTrayItems(ledger, undefined, show).find(item => item.id === 'make-weave');
    button?.click();
    const [proposal] = proposals;
    if (proposals.length !== 1 || !button?.enabled || button.label !== 'Make Weave' || proposal?.runId !== runId)
      return simWorldFailure(runId, 'Run did not produce a proposal');
    const { nodes } = parse(proposal.yaml) as { nodes: Array<{
      id: string; type: string; requires?: string; with: Record<string, string>;
      hitl: { options: { key: string; default?: boolean }[] };
    }> };
    ctx.recorder.event('desktop.ledger.proposal', { runId, nodes });
    if (nodes.length !== 5 || nodes[0].requires !== 'computer-use.run@1' ||
        nodes.slice(1).some(n => n.type !== 'hitl' || Object.keys(n.with).join() !== 'approval'
          || n.hitl.options[1].key !== 'N' || !n.hitl.options[1].default) ||
        /private-value|redacted/.test(proposal.yaml))
      return simWorldFailure(runId, 'Unsafe confirmation or masked input');
    const report = await proposal.play(ctx.universeRoot, [recording!], playLedgerEdges);
    const confirmations = report.rows.filter(row => row.status === 'needs-human');
    if (confirmations.length !== 2 || confirmations.some(row => !readPlay(ctx.universeRoot, row.playId)?.steps
      .some(step => step.type === 'node-exit' && step.node === nodes[0].id && step.outcome === 'done')))
      return simWorldFailure(runId, 'Play did not reach confirmation after the screen action');
    const reopened = createScreenLedger({ dir, runId });
    const badges = reopened.rows().filter(row => row.kind === 'robustness');
    const badge = reopened.runRow().badge;
    ctx.recorder.event('desktop.ledger.robustness', { runId, badge, rows: report.rows });
    const status = screenLedgerTrayItems(reopened, undefined, show).filter(item => item.id === 'weave-status');
    if (status.length !== 1 || status[0]?.label !== badge || badge !== 'Robustness 2/5' ||
        report.rows.length !== 5 || !report.rows.some(row => row.target === nodes[0].id) ||
        badges.length !== 1 || badges[0]?.runId !== runId || badges[0].playIds?.join() !== report.rows.map(r => r.playId).join() ||
        createScreenLedger({ dir, runId: 'other' }).runRow().badge)
      return simWorldFailure(runId, 'Play feedback missing or attached to another run');
    return { ok: true };
  },
}];
