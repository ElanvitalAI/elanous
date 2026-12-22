// Main already supports this cell. Exercise the canvas API and real runner with Play's fake boundaries.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { handleWeavePlay } from '../../../nexus/api/weave-play-api.js';
import { WEAVE_PLAY_ROUTES, type PlayRequest, type PlayResponse } from '../../../nexus/api/weave-play-wire.js';
import { parseAssumptions } from '../../simkit/assumptions.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BROWSER-WEAVE-PLAY-BREAKPOINT-INPUT',
  title: 'One Play breakpoint and one input replacement persist one intervention',
  async run(ctx) {
    const fixtures = join(import.meta.dir, '../../../graph-v2/play/fixtures');
    const yaml = readFileSync(join(fixtures, 'weave-play-demo.yaml'), 'utf8');
    const assumptions = parseAssumptions(readFileSync(join(fixtures, 'weave-play-demo.play.yaml'), 'utf8'));
    const route = WEAVE_PLAY_ROUTES.play('weave-play-demo');
    const play = async (ask: PlayRequest) => {
      const response = await handleWeavePlay('POST', route, new Request('https://sim.invalid/play', {
        method: 'POST', body: JSON.stringify({ yaml, assumptions, ...ask }),
      }), { root: ctx.universeRoot });
      const body = await response.json() as PlayResponse;
      if (response.status !== 200 || !body.ok) throw new Error(`Play refused: ${JSON.stringify(body)}`);
      return body.play;
    };
    const paused = await play({ stopBefore: 'notify' });
    const ledger = () => readFileSync(join(ctx.universeRoot, 'weave-play', paused.playId, 'play.jsonl'), 'utf8')
      .trim().split('\n').map(line => JSON.parse(line));
    const beforeRows = ledger();
    const resumed = await play({ continuePlayId: paused.playId,
      override: { node: 'notify', with: { text: 'Replacement input' }, why: 'Try a shorter note' } });
    const rows = ledger();
    const interventions = rows.filter(row => row.kind === 'intervention');
    const actual = {
      paused: { status: paused.status, at: paused.pausedAt, outputs: paused.outputs.length,
        input: paused.pausedWith, interventions: beforeRows.filter(row => row.kind === 'intervention').length },
      starts: rows.filter(row => row.kind === 'start').length,
      pauses: rows.filter(row => row.kind === 'result' && row.status === 'paused').length,
      replacements: interventions.map(row => ({ seq: row.seq, node: row.node, before: row.before, after: row.after })),
      interventionRows: interventions.length,
      samePlay: resumed.playId === paused.playId && rows.every(row => row.playId === paused.playId),
      resumed: { status: resumed.status, interventions: resumed.interventions.length,
        outputs: resumed.outputs.map(output => ({ kind: output.kind, body: output.body })), liveCalls: resumed.llmCalls.live },
    };
    const expected = {
      paused: { status: 'paused', at: 'notify', outputs: 0,
        input: { channel: 'team', text: '$summarize.result.ref' }, interventions: 0 },
      starts: 1,
      pauses: 1,
      replacements: [{ seq: 1, node: 'notify', before: { channel: 'team', text: '$summarize.result.ref' },
        after: { channel: 'team', text: 'Replacement input' } }],
      interventionRows: 1,
      samePlay: true,
      resumed: { status: 'done', interventions: 1,
        outputs: [{ kind: 'message', body: 'Replacement input' }], liveCalls: 0 },
    };
    ctx.recorder.event('play.breakpoint-input', { actual, expected });
    return isDeepStrictEqual(actual, expected) ? { ok: true }
      : simWorldFailure(JSON.stringify({ actual, expected }), 'Breakpoint input or ledger mismatch');
  },
}];
