// CHATS-DROPPED-BY-AN-OLDER-VERSION-COME-BACK — Settings counts dropped chats (excluding program/auto and deleted) and one press shows them again
import { strict as assert } from 'node:assert';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { ReactTestRenderer } from '../../../../apps/pwa/node_modules/@types/react-test-renderer/index.js';
import { DaemonContext } from '../../../../apps/pwa/src/components/providers/DaemonProvider.js';
import { MissingChatsCard } from '../../../../apps/pwa/src/components/settings/MissingChatsCard.js';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { handleSessionsStoreList, handleSessionsStoreMissing, type SessionStoreCard } from '../../../nexus/api/sessions-store.js';
import { SESSIONS_MISSING_PATH } from '../../../nexus/api/rest-route-paths.js';
import { appendMessage, createSession, deleteSession, listSessions, sessionRoot } from '../../../session/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CHATS-DROPPED-BY-AN-OLDER-VERSION-COME-BACK',
    title: 'Settings counts dropped chats (excluding program/auto and deleted) and one press shows them again',
    async run(ctx) {
      const before = getElanousConfigDirOverride();
      setElanousConfigDir(ctx.universeRoot);
      let tree: ReactTestRenderer | undefined;
      try {
        const say = (id: string, role: 'user' | 'assistant', content: string, extra = {}) =>
          appendMessage(id, { role, content, ts: new Date().toISOString(), ...extra });
        const makeChat = (title: string, extra = {}) => {
          const { id } = createSession({});
          say(id, 'user', title, extra);
          say(id, 'assistant', 'ok');
          return id;
        };

        const currentId = makeChat('Current chat');
        const droppedA = makeChat('Dropped picnic plan');
        const droppedB = makeChat('사라졌던 여행 계획');
        const programId = makeChat('You are the verifier. Read the folder.');
        const autoId = makeChat('[scheduled] Daily summary', { from: { kind: 'system', origin: 'scheduled' } });
        const deletedId = makeChat('Deleted by person');
        deleteSession(deletedId);

        // Simulate an older version (before #65043) that overwrote index.json with only the current chat,
        // leaving the other .jsonl files on disk without entries in index.json or index.kept.json.
        const root = sessionRoot();
        const currentOnly = listSessions({}).filter((m) => m.id === currentId);
        writeFileSync(join(root, 'index.json'), JSON.stringify(currentOnly, null, 2));
        rmSync(join(root, 'index.kept.json'), { force: true });

        const fetchJson = async (path: string, init?: RequestInit) => {
          const req = new Request(`http://scene${path}`, {
            method: init?.method ?? 'GET',
            headers: { authorization: 'Bearer scene' },
          });
          const res = path === SESSIONS_MISSING_PATH
            ? handleSessionsStoreMissing(req, { bearerToken: 'scene' } as never)
            : handleSessionsStoreList(req, { bearerToken: 'scene' } as never);
          return res.json();
        };

        const React = requirePwa('react') as typeof import('../../../../apps/pwa/node_modules/@types/react/index.js');
        const { act, create } = requirePwa('react-test-renderer') as typeof import('../../../../apps/pwa/node_modules/@types/react-test-renderer/index.js');
        await act(async () => {
          tree = create(
            React.createElement(
              DaemonContext.Provider,
              { value: { client: { fetchJson } } as never },
              React.createElement(MissingChatsCard),
            ),
          );
        });

        const rendered = () => JSON.stringify(tree!.toJSON());
        const renderedBeforePress = rendered();

        // C1 + E1 + E2 + U1: Settings shows "2 chats missing from the list" + "Show again" button
        assert.ok(renderedBeforePress.includes('2 chats missing from the list') && renderedBeforePress.includes('Show again'), `C1: expected missing count and Show again button on one row, got: ${renderedBeforePress}`);

        // C2: Reading Settings does NOT restore them; only pressing the button does.
        const beforePress = (await fetchJson('/v1/sessions/store')) as { sessions: SessionStoreCard[] };
        assert.deepEqual(beforePress.sessions.map((s) => s.title), ['Current chat']);

        // Press "Show again" once
        const button = tree!.root.findAllByType('button').find((b) => JSON.stringify(b.props.children) === JSON.stringify('Show again'));
        assert.ok(button, 'Show again button must exist');
        await act(async () => {
          await button.props.onClick();
        });

        // After one press: card disappears (0 missing) and both dropped person chats appear in the chat list;
        // program, automatic, and deleted chats remain excluded.
        assert.equal(rendered(), 'null', 'missing chats card hides once count is 0');
        const afterPress = (await fetchJson('/v1/sessions/store')) as { sessions: SessionStoreCard[] };
        assert.ok(beforePress.sessions.length === 1 && beforePress.sessions[0]?.title === 'Current chat' && afterPress.sessions.length === 3, 'C2: only pressing Show again restores the 2 dropped chats');
        assert.ok(!afterPress.sessions.some((s) => s.id === programId || s.id === autoId || s.id === deletedId));
        assert.ok(!renderedBeforePress.includes('3 chats missing') && !afterPress.sessions.some((s) => s.id === deletedId), 'E2: deleted chat is neither counted nor restored');
        assert.ok(renderedBeforePress.includes('2 chats missing from the list') && afterPress.sessions.map((s) => s.title).sort().join(',') === ['Current chat', 'Dropped picnic plan', '사라졌던 여행 계획'].sort().join(','), 'U1: 2 missing shown before press, 2 dropped chats listed after press');

        // Pressing again / calling POST again is idempotent
        const secondPost = (await fetchJson(SESSIONS_MISSING_PATH, { method: 'POST' })) as { ok: boolean; restored: number; count: number };
        assert.deepEqual(secondPost, { ok: true, restored: 0, count: 0 });

        // Unreadable index.json is never reported as 0
        const brokenRoot = join(ctx.universeRoot, 'broken-sessions');
        mkdirSync(brokenRoot, { recursive: true });
        writeFileSync(join(brokenRoot, 'index.json'), '{');
        const brokenRes = handleSessionsStoreMissing(
          new Request(`http://scene${SESSIONS_MISSING_PATH}`, { headers: { authorization: 'Bearer scene' } }),
          { bearerToken: 'scene' } as never,
          brokenRoot,
        );
        assert.equal(brokenRes.status, 500);
        assert.deepEqual(await brokenRes.json(), { ok: false, error: 'unreadable' });

        ctx.recorder.event('project.check', {
          beforeCount: 2,
          listedBefore: beforePress.sessions.length,
          listedAfter: afterPress.sessions.length,
          restoredIds: [droppedA, droppedB].length,
        });
        return { ok: true };
      } catch (error) {
        return simWorldFailure(error instanceof Error ? error.message : String(error));
      } finally {
        if (tree) {
          const { act } = requirePwa('react-test-renderer') as typeof import('../../../../apps/pwa/node_modules/@types/react-test-renderer/index.js');
          await act(async () => { tree!.unmount(); });
        }
        if (before) setElanousConfigDir(before);
        else resetElanousConfigDir();
      }
    },
  },
];
