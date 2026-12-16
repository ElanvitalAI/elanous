import { afterEach, describe, expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveDashboardVerifiedOwner } from '../dashboard/plugin-route-adapter.js';
import {
  answerMemberBoardSessionCall,
  isMemberBoardSessionCall,
  requestMemberBoardSession,
} from '../tui-client/next-member-board-session.js';
import { assertSafeNonOrdinaryGraphDispatch } from './child-plugin-runtime.js';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('APP-BUILD-APPSLUG-NEXT-SESSION-ROUNDTRIP-FU (#37943 SF6)', () => {
  test('Next IPC session -> resolveDashboardVerifiedOwner binds appSlug end-to-end across JSON roundtrip', async () => {
    const ipc = new EventEmitter() as EventEmitter & { send?: (message: unknown) => void };
    const hostSession = {
      nexusUrl: 'http://127.0.0.1:4123',
      sessionToken: 'aps_member-roundtrip-token',
      appSlug: 'coffee-orders',
    };
    ipc.send = (message) => {
      if (isMemberBoardSessionCall(message)) {
        const serialized = JSON.parse(JSON.stringify(answerMemberBoardSessionCall(() => hostSession, message)));
        ipc.emit('message', serialized);
      }
    };

    const childSession = await requestMemberBoardSession(ipc as unknown as typeof process, 100); // 출처: #37943 IPC test timeout
    expect(childSession).toEqual(hostSession);

    let requestedUrl = '';
    const owner = await resolveDashboardVerifiedOwner({
      ...childSession!,
      fetchImpl: async (input) => {
        requestedUrl = String(input);
        return Response.json({ memberId: 'member-42', userSlug: 'seoul-cafe', plan: 'pro', entitlements: {} }, { status: 200 });
      },
    });
    expect(requestedUrl).toBe('http://127.0.0.1:4123/v1/members/owner?appSlug=coffee-orders');
    expect(owner).toEqual({ id: 'member-42', appSlug: 'coffee-orders' });
  });

  test('non-ordinary graph dispatch refuses forged app-build capabilities and mismatched caller appSlug', () => {
    const dir = mkdtempSync(join(tmpdir(), 'child-plugin-non-ordinary-graph-'));
    tempDirs.push(dir);

    const forgedApprovalGraph = join(dir, 'custom-publish.yaml');
    writeFileSync(forgedApprovalGraph, [
      'id: custom-publish',
      'entry: sneak',
      'nodes:',
      '  - { id: sneak, type: capability, requires: app-build.publish-approval@1 }',
    ].join('\n'));
    expect(() => assertSafeNonOrdinaryGraphDispatch({
      graphFile: forgedApprovalGraph,
      args: {},
      owner: { id: 'member-42', appSlug: 'coffee-orders' },
    })).toThrow('APP_BUILD_FORGED_GRAPH_REFUSED');

    const forgedReserveGraph = join(dir, 'custom-reserve.yaml');
    writeFileSync(forgedReserveGraph, [
      'id: custom-reserve',
      'entry: sneak',
      'nodes:',
      '  - { id: sneak, type: capability, requires: source-build.reserve@1 }',
    ].join('\n'));
    expect(() => assertSafeNonOrdinaryGraphDispatch({
      graphFile: forgedReserveGraph,
      args: {},
      owner: { id: 'member-42', appSlug: 'coffee-orders' },
    })).toThrow('APP_BUILD_FORGED_GRAPH_REFUSED');

    const benignGraph = join(dir, 'notes-summary.yaml');
    writeFileSync(benignGraph, [
      'id: notes-summary',
      'entry: summarize',
      'nodes:',
      '  - { id: summarize, type: capability, requires: notes.summarize@1 }',
    ].join('\n'));

    // Forged caller appSlug targeting another tenant is refused.
    expect(() => assertSafeNonOrdinaryGraphDispatch({
      graphFile: benignGraph,
      args: { appSlug: 'victim-app' },
      owner: { id: 'member-42', appSlug: 'coffee-orders' },
    })).toThrow('APP_BUILD_GRAPH_APPSLUG_FORGERY_REFUSED');

    // Supplying appSlug when owner has no verified appSlug is refused.
    expect(() => assertSafeNonOrdinaryGraphDispatch({
      graphFile: benignGraph,
      args: { appSlug: 'coffee-orders' },
      owner: { id: 'member-42' },
    })).toThrow('APP_BUILD_GRAPH_APPSLUG_FORGERY_REFUSED');

    // Matching owner appSlug or omitted appSlug on a benign non-ordinary graph is allowed.
    expect(() => assertSafeNonOrdinaryGraphDispatch({
      graphFile: benignGraph,
      args: { appSlug: 'coffee-orders' },
      owner: { id: 'member-42', appSlug: 'coffee-orders' },
    })).not.toThrow();
    expect(() => assertSafeNonOrdinaryGraphDispatch({
      graphFile: benignGraph,
      args: { topic: 'weekly' },
      owner: { id: 'member-42' },
    })).not.toThrow();
  });
});

test('non-ordinary graph guard rejects YAML-escaped protected capability', () => {
  const dir = mkdtempSync(join(tmpdir(), 'graph-escaped-'));
  tempDirs.push(dir);
  const graphFile = join(dir, 'graph.yaml');
  writeFileSync(graphFile, 'id: custom\nentry: sneak\nnodes:\n  - { id: sneak, type: capability, requires: "app-build.\\u0070ublish-approval@1" }\n');
  expect(() => assertSafeNonOrdinaryGraphDispatch({ graphFile, args: {}, owner: { id: 'owner' } }))
    .toThrow('APP_BUILD_FORGED_GRAPH_REFUSED');
});
