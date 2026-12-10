import { afterEach, expect, test } from 'bun:test';
import { defaultSeams } from '../self-implement/seams.js';
import { setAppApiExecFileForTest } from '../self-implement/app-api-budget.js';

const marker = '<!-- elanous:pr-card -->';
afterEach(() => setAppApiExecFileForTest(undefined));

test('card changes update one comment and deletion allows recreation', async () => {
  let comments: Array<{ id: number; body: string }> = [];
  let next = 1;
  let patches = 0;
  setAppApiExecFileForTest(async (_file, args) => {
    if (args.includes('--slurp')) return { stdout: JSON.stringify([comments]) };
    if (args.includes('PATCH')) {
      const id = Number(args.find(a => a.includes('issues/comments/'))!.split('/').at(-1));
      const comment = comments.find(c => c.id === id)!;
      comment.body = args.find(a => a.startsWith('body='))!.slice(5);
      patches++;
      return { stdout: '{}' };
    }
    if (args[0] === 'pr' && args[1] === 'comment') {
      comments.push({ id: next++, body: args[args.indexOf('--body') + 1]! });
      return { stdout: '{}' };
    }
    throw new Error(`unexpected gh call: ${args.join(' ')}`);
  });
  const post = defaultSeams().postPrComment!;
  await post({ number: 1, cwd: process.cwd(), body: `${marker}\ninitial` });
  for (const status of ['pregate', 'review: review-results/pr-1.json', 'train']) {
    await post({ number: 1, cwd: process.cwd(), body: `${marker}\n${status}` });
  }
  expect(comments).toHaveLength(1);
  expect(comments[0]!.body).toBe(`${marker}\ntrain`);
  expect(patches).toBe(3);
  comments = [];
  await post({ number: 1, cwd: process.cwd(), body: `${marker}\nrecreated` });
  expect(comments).toEqual([{ id: 2, body: `${marker}\nrecreated` }]);
  await post({ number: 1, cwd: process.cwd(), body: 'ordinary comment' });
  await post({ number: 1, cwd: process.cwd(), body: 'ordinary comment' });
  expect(comments.slice(1).map(c => c.body)).toEqual(['ordinary comment', 'ordinary comment']);
});

test('a human comment quoting the marker is not the status card', async () => {
  const comments = [{ id: 41, body: `Please use ${marker} for the card` }];
  setAppApiExecFileForTest(async (_file, args) => {
    if (args.includes('--slurp')) return { stdout: JSON.stringify([comments]) };
    if (args[0] === 'pr' && args[1] === 'comment') {
      comments.push({ id: 42, body: args[args.indexOf('--body') + 1]! });
      return { stdout: '{}' };
    }
    throw new Error(`unexpected gh call: ${args.join(' ')}`);
  });
  await defaultSeams().postPrComment!({ number: 1, cwd: process.cwd(), body: `${marker}\nstate` });
  expect(comments).toEqual([
    { id: 41, body: `Please use ${marker} for the card` },
    { id: 42, body: `${marker}\nstate` },
  ]);
});

test('card lookup errors do not create duplicate comments', async () => {
  let calls = 0;
  setAppApiExecFileForTest(async () => {
    calls++;
    throw new Error('lookup failed');
  });
  await expect(defaultSeams().postPrComment!({ number: 1, cwd: process.cwd(), body: `${marker}\nstate` })).rejects.toThrow('lookup failed');
  expect(calls).toBe(1);
});

test('a card whose first line carries text after the marker is still found and edited in place (#44448 review)', async () => {
  const comments: Array<{ id: number; body: string }> = [];
  let patches = 0;
  setAppApiExecFileForTest(async (_file, args) => {
    if (args.includes('--slurp')) return { stdout: JSON.stringify([comments]) };
    if (args.includes('PATCH')) {
      const id = Number(args.find(a => a.includes('issues/comments/'))!.split('/').at(-1));
      comments.find(c => c.id === id)!.body = args.find(a => a.startsWith('body='))!.slice(5);
      patches++;
      return { stdout: '{}' };
    }
    if (args[0] === 'pr' && args[1] === 'comment') { comments.push({ id: comments.length + 1, body: args[args.indexOf('--body') + 1]! }); return { stdout: '{}' }; }
    throw new Error(`unexpected gh call: ${args.join(' ')}`);
  });
  const post = defaultSeams().postPrComment!;
  await post({ number: 1, cwd: process.cwd(), body: `${marker} 상태 pregate` });
  await post({ number: 1, cwd: process.cwd(), body: `${marker} 상태 review` });
  expect(comments).toEqual([{ id: 1, body: `${marker} 상태 review` }]);
  expect(patches).toBe(1);
});
