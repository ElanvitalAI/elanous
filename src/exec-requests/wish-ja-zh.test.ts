import { expect, test } from 'bun:test';
import { planExecRequest } from './planner.js';

const graphs = async () => ['guest-drawing', 'guest-book', 'guest-toast'].map(id => ({ id, title: id, description: '', path: '' }));

test('Japanese and Chinese wishes use existing graphs without planning', async () => {
  for (const [text, id] of [['クジラを描いてください', 'guest-drawing'], ['画一只鲸鱼', 'guest-drawing'], ['芳名帳に「おめでとうございます」と書いてください', 'guest-book']] as const) {
    let planned = false;
    const result = await planExecRequest(text, { graphs, seats: () => ['CXO', 'CMO'], judge: async () => { planned = true; throw new Error('unexpected planner'); } });
    expect(planned).toBe(false);
    expect(result[0]?.graphId).toBe(id);
    expect(result[0]?.inputs.ask).toBe(text);
  }
});

test('drink requests reach the planner unchanged when no drink graph exists', async () => {
  for (const text of ['水をください', '请给我一杯水']) {
    const planned: string[] = [];
    await planExecRequest(text, {
      graphs,
      seats: () => ['CXO'],
      judge: async (request) => {
        planned.push(request);
        return [{ seat: 'CXO', title: 'planned', graphId: '', inputs: {} }];
      },
    });
    expect(planned).toEqual([text]);
  }
});
