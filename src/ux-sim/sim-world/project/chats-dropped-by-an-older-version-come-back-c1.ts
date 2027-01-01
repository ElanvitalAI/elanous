// CHATS-DROPPED-BY-AN-OLDER-VERSION-COME-BACK-C1 — Settings show how many chats have their file but no place in the list, in one line with a button to show them again
import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { DaemonContext } from '../../../../apps/pwa/src/components/providers/DaemonProvider.js';
import { MissingChatsCard } from '../../../../apps/pwa/src/components/settings/MissingChatsCard.js';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { handleSessionsStoreList, handleSessionsStoreMissing, type SessionStoreCard } from '../../../nexus/api/sessions-store.js';
import { SESSIONS_MISSING_PATH } from '../../../nexus/api/rest-route-paths.js';
import { appendMessage, createSession, deleteSession, listSessions, sessionRoot } from '../../../session/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type TestNode = {
  props: Record<string, unknown> & { children?: unknown; onClick?: () => Promise<void> | void };
  parent: TestNode | null;
  findByType(type: string): TestNode;
};
type ReactTestRenderer = {
  toJSON(): unknown;
  unmount(): void;
  root: {
    findByProps(props: Record<string, unknown>): TestNode;
    findAllByType(type: string): TestNode[];
  };
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CHATS-DROPPED-BY-AN-OLDER-VERSION-COME-BACK-C1',
    title: 'Settings show how many chats have their file but no place in the list, in one line with a button to show them again',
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

        // Simulate an older version that overwrote index.json with only the current chat.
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

        const React = requirePwa('react') as { createElement: (component: unknown, props?: unknown, ...children: unknown[]) => unknown };
        const { act, create } = requirePwa('react-test-renderer') as { act: (fn: () => Promise<void> | void) => Promise<void>; create: (el: unknown) => ReactTestRenderer };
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

        // C1: Settings shows missing count and "Show again" button in one row
        const countNode = tree!.root.findByProps({ 'data-el': 'settings.missing-chats.count' });
        const rowParent = countNode.parent;
        assert.ok(rowParent, 'C1: count line must have a parent row');
        const rowButton = rowParent.findByType('button');
        assert.ok(
          JSON.stringify(countNode.props.children).includes('2 chats missing from the list')
            && JSON.stringify(rowButton.props.children) === JSON.stringify('Show again'),
          `C1: expected count and Show again button in one line, got: ${renderedBeforePress}`,
        );

        // U1: Shipped SettingsPanel mounts MissingChatsCard
        const settingsPanel = readFileSync(
          join(process.cwd(), 'apps/pwa/src/components/settings/SettingsPanel.tsx'),
          'utf8',
        );
        assert.ok(settingsPanel.includes('<MissingChatsCard />'), 'U1: SettingsPanel must mount MissingChatsCard');

        // E1: Reading Settings does not modify index.json; pressing Show again restores only omitted person chats
        const beforePress = (await fetchJson('/v1/sessions/store')) as { sessions: SessionStoreCard[] };
        assert.deepEqual(beforePress.sessions.map((s) => s.title), ['Current chat']);

        const button = tree!.root.findAllByType('button').find((b) => JSON.stringify(b.props.children) === JSON.stringify('Show again'));
        assert.ok(button, 'Show again button must exist');
        await act(async () => {
          assert.ok(button.props.onClick, 'Show again button must have a click handler');
          await button.props.onClick();
        });

        assert.equal(rendered(), 'null', 'missing chats card hides once count is 0');
        const afterPress = (await fetchJson('/v1/sessions/store')) as { sessions: SessionStoreCard[] };
        assert.equal(afterPress.sessions.length, 3, 'E1: pressing Show again restores the 2 dropped chats');
        assert.ok(!afterPress.sessions.some((s) => s.id === programId || s.id === autoId || s.id === deletedId), 'E1: program/auto/deleted remain excluded');
        assert.deepEqual(
          afterPress.sessions.map((s) => s.title).sort(),
          ['Current chat', 'Dropped picnic plan', '사라졌던 여행 계획'].sort(),
        );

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
          const { act } = requirePwa('react-test-renderer') as { act: (fn: () => Promise<void> | void) => Promise<void> };
          await act(async () => { tree!.unmount(); });
        }
        if (before) setElanousConfigDir(before);
        else resetElanousConfigDir();
      }
    },
  },
];
