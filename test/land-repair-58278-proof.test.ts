import { readFileSync } from 'node:fs';
import { expect, test } from 'bun:test';
import { parseGoalContract } from '../src/kit/goal-contract/index.js';

test('PR 58278 contracts remain complete and retain their proof and edge rows', () => {
  const cases = [
    { goal: 'FU-EDGE-CHAT-BACK-TO-MESSAGE-E1-REST-E1', core: ['C1'], claims: ['Choosing an earlier user message to restart shows the conversation up to that message and puts the selected text in the input as a draft; the original conversation remains available, as checked by desktop/CHAT-BACK-TO-MESSAGE.'], edge: 'pinned', edgeCase: 'After restarting from an earlier message, the complete original conversation, including the selected and later messages, can still be brought back.', event: "Click the earlier user message's restart button in ChatHistory through the shipped chat entry; the earlier conversation and selected draft appear, and the original transcript remains available.", ref: 'desktop/FU-EDGE-CHAT-BACK-TO-MESSAGE-E1-REST-E1', universeKind: 'sim', universeRef: 'desktop/FU-EDGE-CHAT-BACK-TO-MESSAGE-E1-REST-E1' },
    { goal: 'MARKET-WEB-PAGE', core: ['C1', 'C2'], claims: ['Every public studio has a web page with pictures and a button that opens or installs the app at that studio.', 'The public studio pages show the same studios as the in-app shelf, using the same studio declarations.'], edge: 'fixed', edgeCase: 'A studio that is taken down has a page that says it is no longer available, without an install button.', event: 'Request a public studio page by studio ID through the shipped studio route; it shows the studio and its picture and install button without a device connection.', ref: 'desktop/MARKET-WEB-PAGE', universeKind: 'synthetic', universeRef: 'eln sim run desktop/MARKET-WEB-PAGE' },
  ] as const;
  for (const row of cases) {
    const raw = readFileSync(new URL(`../docs/goals/${row.goal}.contract.yaml`, import.meta.url), 'utf8');
    const parsed = parseGoalContract(raw);
    if ('error' in parsed) throw new Error(`${row.goal}: ${parsed.error}`);
    expect(parsed.incomplete).toBeUndefined();
    expect(parsed.value.goal).toBe(row.goal);
    expect(parsed.value.sim).toEqual({ device: 'desktop', status: 'exists' });
    expect(parsed.value.core.map(item => item.id)).toEqual([...row.core]);
    expect(parsed.value.core.map(item => item.claim)).toEqual([...row.claims]);
    expect(parsed.value.edges.map(item => item.case)).toEqual([row.edgeCase]);
    expect(parsed.value.universe?.map(item => item.event)).toEqual([row.event]);
    for (const item of parsed.value.core) {
      expect(item.security4).toBe('none');
      expect(item.proof).toEqual({ kind: 'sim', ref: row.ref, status: 'new' });
    }
    expect(parsed.value.edges.map(item => [item.id, item.expect, item.proof])).toEqual([
      ['E1', row.edge, { kind: 'sim', ref: row.ref, status: 'new' }],
    ]);
    expect(parsed.value.universe?.map(item => [item.id, item.universe, item.proof])).toEqual([
      ['U1', 'test', { kind: row.universeKind, ref: row.universeRef, status: 'new' }],
    ]);
  }
});
