import { deepStrictEqual, strictEqual } from 'node:assert';
import { GithubGovernor } from '../../../github/gh-governor.js';
import { createFakeGh } from '../../fake-gh.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GH-QUOTA-BURN-1204-1',
  title: 'Governor suppresses duplicate requests and attributes GitHub consumption',
  async run(ctx) {
    const gh = createFakeGh({ repository: 'acme/widget', prs: [
      { number: 7, title: 'seven', branch: 'a', createdAt: '2026-01-01', updatedAt: '2026-01-01' },
      { number: 9, title: 'nine', branch: 'b', createdAt: '2026-01-01', updatedAt: '2026-01-01' },
    ] });
    const governor = new GithubGovernor({
      read: async () => JSON.parse(gh.api(['api', '/repos/acme/widget/pulls?state=open'])),
      readPrs: async (_target, numbers) => {
        const prs = JSON.parse(gh.api(['api', '/repos/acme/widget/pulls?state=open'])) as { number: number; title: string }[];
        return Object.fromEntries(prs.filter(pr => numbers.includes(pr.number)).map(pr => [pr.number, { title: pr.title }]));
      },
      mutate: async () => gh.api(['pr', 'edit', '7', '--title', 'updated']),
    });
    const target = 'github.com/acme/widget';
    const read = { caller: 'first', target, key: 'pulls', kind: 'rest' as const };
    const titles = (value: unknown) => (value as { title: string }[]).map(pr => pr.title);
    deepStrictEqual(titles(await governor.read(read)), ['seven', 'nine']);
    deepStrictEqual(titles(await governor.read({ ...read, caller: 'second' })), ['seven', 'nine']);
    strictEqual(gh.calls.length, 1);
    const pr = (caller: string, number: number) => ({ caller, target, number, fields: ['title'] });
    deepStrictEqual(await Promise.all([governor.readPr(pr('third', 7)), governor.readPr(pr('fourth', 9))]), [{ title: 'seven' }, { title: 'nine' }]);
    strictEqual(gh.calls.length, 2);
    await governor.mutate({ caller: 'writer', target, key: 'pr/7', kind: 'graphql' });
    deepStrictEqual(await governor.readPr(pr('fifth', 7)), { title: 'updated' });
    strictEqual(gh.calls.length, 4);
    deepStrictEqual(governor.ledger, [
      { caller: 'first', outcome: 'executed' }, { caller: 'second', outcome: 'cache-hit' },
      { caller: 'third', outcome: 'executed' }, { caller: 'fourth', outcome: 'batched' },
      { caller: 'writer', outcome: 'executed' }, { caller: 'fifth', outcome: 'executed' },
    ]);
    ctx.recorder.event('github-governor', { deviceCalls: gh.calls.length, ledger: governor.ledger });
    return { ok: true };
  },
}];
