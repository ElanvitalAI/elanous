import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { appendHotSplitRow, HOT_SPLIT_LOG, hotSplitTick, readHotSplitRows, type HotSplitIo } from '../../../kit/feature-overlap/hot-split.js';
import { loadOverlapPolicy, type OverlapEdge } from '../../../kit/feature-overlap/index.js';
import { acpFinishReason, acpLlmCapabilities, readAcpSubscriptionUsage } from '../../../llm/acp-llm/provider.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const CELL = 'HOT-FILE-SPLIT-PROVIDER-EC4F07';
const DIR = 'src/llm/acp-llm/';
const PROVIDER = DIR + 'provider.ts';

// Replay identical feature pairs. One side changes streaming, the other rotates
// through probes, capabilities, pool lifetime and streaming itself.
function workload(): [OverlapEdge[], OverlapEdge[]] {
  const modules = ['provider.ts', 'subscription-usage.ts', 'capabilities.ts', 'pool-registry.ts']
    .map(name => ({ file: DIR + name, source: readFileSync(join(import.meta.dir, '../../../../', DIR, name), 'utf8') }));
  const owners = ['readAcpSubscriptionUsage', 'acpLlmCapabilities', 'acpLlmPoolFor', 'makeAcpLlmProvider'].map(symbol => {
    const matches = modules.filter(m => m.source.includes('function ' + symbol + '('));
    if (matches.length !== 1) throw new Error('Expected one implementation of ' + symbol);
    return matches[0]!.file;
  });
  const before: OverlapEdge[] = [];
  const after: OverlapEdge[] = [];
  for (let i = 0; i < 41; i++) {
    const edge: OverlapEdge = {
      a: 'stream-' + i, b: 'peer-' + i, kind: 'file', level: 'medium', weight: i === 40 ? 0.72 : 0.46,
      files: [PROVIDER], symbols: [], concepts: [], conflict: null, clash: false, next: 'record-only', basis: 'Synthetic ACP changes',
    };
    before.push(edge);
    after.push({ ...edge, files: owners[i % 4] === owners[3] ? [owners[3]!] : [] });
  }
  return [before, after];
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'ACP provider split reduces seven-day feature overlap',
  async run({ universeRoot, recorder }) {
    const usage = await readAcpSubscriptionUsage('agy', {
      command: 'fake-agy',
      run: async (cmd, args) => {
        if (cmd !== 'fake-agy' || args.join(' ') !== '-p /usage') throw new Error('Unexpected usage probe');
        return 'Gemini Models\tFive Hour Limit Remaining\t5%\t2026-12-03T05:00:00Z\n';
      },
    });
    const caps = acpLlmCapabilities('agy');
    if (usage.pools[0]?.remainingPct !== 5 || caps.images !== null || caps.route !== 'acp:agy' || acpFinishReason('end_turn') !== 'stop')
      return simWorldFailure('ACP behavior changed', 'Expected 5% remaining, unknown image support and normal stop');

    const policy = loadOverlapPolicy().hotFileSplit;
    let edges: OverlapEdge[] = [];
    let landed = false;
    const io: HotSplitIo = {
      readMap: () => ({ nodes: [], edges }),
      readRows: () => readHotSplitRows(universeRoot),
      append: row => appendHotSplitRow(universeRoot, row),
      addCell: cell => recorder.event('board.registered', { cell: cell.id }),
      cellDone: id => landed && id === CELL,
      log: (event, data) => recorder.event(HOT_SPLIT_LOG + '.' + event, data),
    };
    function tick(day: number, batch: OverlapEdge[] = []) {
      edges = batch;
      return hotSplitTick(io, policy, new Date(Date.UTC(2026, 11, 1 + day)));
    }
    const [before, after] = workload();
    for (let d = 0; d < 3; d++) tick(d, before.filter((_, i) => i % 3 === d));
    const reg = io.readRows().find(r => r.kind === 'registered' && r.cell === CELL);
    landed = true;
    tick(3);
    for (let d = 0; d < 3; d++) tick(4 + d, after.filter((_, i) => i % 3 === d));
    tick(9);
    const early = io.readRows().some(r => r.kind === 'measured');
    const receipt = tick(10).find(r => r.event === 'measured' && r.cell === CELL);
    tick(11);
    const rows = io.readRows().filter(r => r.kind === 'measured' && r.cell === CELL);
    recorder.event('done-when', { synthetic: true, early, receipt });
    return reg?.kind === 'registered' && reg.days === 3 && reg.pairs.length === 41 && !early && rows.length === 1 &&
      receipt?.ok && receipt.file === PROVIDER && receipt.before === 19.12 && receipt.after === 4.6 && receipt.decreased
      ? { ok: true } : simWorldFailure('ACP overlap mismatch', 'Expected one seven-day receipt from 19.12 to 4.6');
  },
}];
