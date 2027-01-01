import { expect, test } from 'bun:test';
import { act, create } from 'react-test-renderer';
import { WeaveQualityBoard } from './WeaveQualityBoard';
import { byEl, oneEl, text } from './weave-play-test-harness';

const result = { verdict: 'repair', why: 'Findings need repair', steps: {
  findings: { status: 'bad', why: 'Two findings', n: 2 }, tested: { status: 'good', why: 'Tests passed' },
  breaks: { status: 'unmeasured', why: 'No baseline' }, unsteady: { status: 'good', why: 'Stable' },
} };
test('quality@1 shows its latest result and four short trends', async () => {
  const client = { getGraphRunFeed: async () => ({ id: 'build', runs: [{ runId: 'a' }] }),
    getGraphRunFeedRun: async () => ({ id: 'build', ledger: { quality: [{ node: 'check', result }] } }) } as any;
  let tree!: ReturnType<typeof create>;
  await act(async () => { tree = create(<WeaveQualityBoard client={client} graphId="build" />); });
  expect(text(oneEl(tree.root, 'weave.quality.verdict'))).toBe('repair · Findings need repair');
  expect(text(oneEl(tree.root, 'weave.quality.findings'))).toContain('bad · Two findings (2)');
  for (const axis of ['findings', 'tested', 'breaks', 'unsteady']) {
    expect(text(oneEl(tree.root, `weave.quality.${axis}.trend`))).toContain('Fewer than ten points (1)');
  }
  expect(byEl(tree.root, 'weave.quality.error')).toHaveLength(0);
  act(() => tree.unmount());
});

test('a failed feed read remains an error', async () => {
  const client = { getGraphRunFeed: async () => { throw new Error('offline'); }, getGraphRunFeedRun: async () => ({}) } as any;
  let tree!: ReturnType<typeof create>;
  await act(async () => { tree = create(<WeaveQualityBoard client={client} graphId="build" />); });
  expect(text(oneEl(tree.root, 'weave.quality.error'))).toContain('could not be read');
  expect(byEl(tree.root, 'weave.quality.verdict')).toHaveLength(0);
  act(() => tree.unmount());
});
