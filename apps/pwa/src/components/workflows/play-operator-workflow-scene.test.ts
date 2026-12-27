import { expect, test } from 'bun:test';
import { exerciseWorkflowPlayOperator } from './play-operator-workflow-scene';

test('workflow draft play and keyboard paths follow operator identity', async () => {
  const actual = await exerciseWorkflowPlayOperator();
  expect(actual).toMatchObject({ customer: { buttons: 0, draft: 1 }, customerKeyRequests: 0, operatorButtons: 1, operatorKeyRequests: 0, requests: 1, status: true, afterDemotion: 0, statusAfterDemotion: false });
  expect(actual.lastRequest).toMatchObject({ id: 'draft-graph', body: { weaveDraftId: 'draft-1', universe: 'sim' } });
});

test('workflow draft play stays stable across repeated real-path runs', async () => {
  const expected = { customer: { buttons: 0, draft: 1 }, customerKeyRequests: 0, operatorButtons: 1, operatorKeyRequests: 0, requests: 1, status: true, afterDemotion: 0, statusAfterDemotion: false };
  expect(await exerciseWorkflowPlayOperator()).toMatchObject(expected);
  expect(await exerciseWorkflowPlayOperator()).toMatchObject(expected);
});
