// A made-up project, searched through the shipped route.
import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { madeUp } from './docs-made-up-set.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOCS-SEARCH-ALL', title: 'Find a word in documents of different kinds',
  async run(ctx) {
    const client = madeUp(join(ctx.universeRoot, 'project'), {
      'docs/requirements.md': '결제를 받는다\n'.normalize('NFD'),
      'docs/flow.excalidraw': JSON.stringify({ elements: [{ id: 'payment', type: 'text', text: '결제' }] }),
      'docs/sequence.mmd': 'App->>Server: 결제\n',
    });
    const response = await client.fetchResponse('/v1/design/docs?action=search&words=%EA%B2%B0%EC%A0%9C');
    const result = await response.json() as { hits: { path: string; at?: string }[] };
    const actual = result.hits.map((hit) => [hit.path, hit.at ?? null]);
    const expected = [['docs/flow.excalidraw', 'payment'], ['docs/requirements.md', null], ['docs/sequence.mmd', null]];
    ctx.recorder.event('design.docs', { name: 'search places', actual, expected });
    if (JSON.stringify(actual) !== JSON.stringify(expected)) return simWorldFailure(`search places: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`, 'search places');
    return { ok: true };
  },
}];
