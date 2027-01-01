import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { MemberMiniBoardScreen, MemberMiniBoardView } from './MemberMiniBoardView';
import { createMemberMiniBoardApi, type MemberMiniBoardApi } from '@/lib/member-mini-board-api';
import type { AppVersionHistoryItem, BriefingCard, MemberBoardCard } from './member-board-model';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const card = (state: MemberBoardCard['state'], resultUrl?: string): MemberBoardCard => ({
  id: state, memberId: 'member-a', title: `카드 ${state}`, state, progress: '진행 상태', resultUrl, runId: 'run-12345678',
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

async function flushEffects() {
  for (let index = 0; index < 10; index += 1) await Promise.resolve();
}

describe('member mini board surface', () => {
  test('clears the previous member board until the next owner and data are both verified', async () => {
    const ownerB = deferred<{ memberId: string; appSlug: string }>();
    const boardB = deferred<unknown>();
    const briefingsB = deferred<unknown>();
    let ownerCalls = 0;
    let boardCalls = 0;
    let briefingCalls = 0;
    const api: MemberMiniBoardApi = {
      getVerifiedOwner: () => ++ownerCalls === 1
        ? Promise.resolve({ memberId: 'member-a', appSlug: 'app-a' }) : ownerB.promise,
      getBoard: () => ++boardCalls === 1
        ? Promise.resolve({ cards: [card('proposed')] }) : boardB.promise,
      getBriefings: () => ++briefingCalls === 1
        ? Promise.resolve({ briefings: [{ memberId: 'member-a', day: 'today', topics: [{ title: 'A private briefing' }] }] }) : briefingsB.promise,
      subscribe: () => () => {},
    };
    let tree!: ReactTestRenderer;
    await act(async () => { tree = create(<MemberMiniBoardScreen api={api} />); await flushEffects(); });
    const rendered = () => JSON.stringify(tree.toJSON());
    expect(rendered()).toContain('카드 proposed');
    expect(rendered()).toContain('A private briefing');

    await act(async () => {
      tree.root.findAllByType('button')[0]!.props.onClick();
      await flushEffects();
    });
    expect(rendered()).toContain('회원 세션과 본인 앱 소유권을 확인하고 있습니다');
    expect(rendered()).not.toContain('카드 proposed');
    expect(rendered()).not.toContain('A private briefing');

    await act(async () => { ownerB.resolve({ memberId: 'member-b', appSlug: 'app-b' }); await flushEffects(); });
    expect(rendered()).not.toContain('카드 proposed');
    expect(rendered()).not.toContain('A private briefing');

    await act(async () => {
      boardB.resolve({ cards: [{ ...card('deployed', 'https://member-b.example.test'), memberId: 'member-b' }] });
      briefingsB.resolve({ briefings: [{ memberId: 'member-b', day: 'today', topics: [{ title: 'B private briefing' }] }] });
      await flushEffects();
    });
    expect(rendered()).toContain('카드 deployed');
    expect(rendered()).toContain('B private briefing');
    expect(rendered()).not.toContain('카드 proposed');
    await act(async () => tree.unmount());
  });

  test('simulates Nexus GET /v1/board through the member screen and hides other members', async () => {
    const requests: Array<{ url: string; init?: RequestInit }> = [];
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      requests.push({ url, init });
      const path = new URL(url).pathname;
      if (path === '/v1/members') return Response.json({ member: { id: 'member-a' }, appSlot: { appSlug: 'lecture-scrap' } });
      if (path === '/v1/members/owner') return Response.json({ memberId: 'member-a', appSlug: 'lecture-scrap' });
      if (path === '/v1/board') return Response.json({ cards: [
        { id: 'task-a', memberId: 'member-a', title: '내 배포 카드', state: 'deployed', resultUrl: 'https://demo.example.test/member-a', updatedAt: '2026-11-09T08:00:00.000Z' },
        { id: 'task-b', memberId: 'member-b', title: '다른 회원 카드', state: 'proposed' },
      ] });
      if (path === '/v1/briefings') return Response.json({ briefings: [
        { id: 'brief-a', memberId: 'member-a', day: '2026-11-09', topics: [{ title: '내 브리핑' }] },
        { id: 'brief-b', memberId: 'member-b', day: '2026-11-09', topics: [{ title: '다른 회원 브리핑' }] },
      ] });
      return new Response(null, { status: 404 });
    }) as typeof fetch;
    const api = createMemberMiniBoardApi('https://nexus.example.test/', fetchImpl, () => ({
      addEventListener() {}, close() {},
    }) as unknown as EventSource);
    let tree!: ReactTestRenderer;
    await act(async () => { tree = create(<MemberMiniBoardScreen api={api} />); await flushEffects(); });

    const rendered = JSON.stringify(tree.toJSON());
    expect(rendered).toContain('내 배포 카드');
    expect(rendered).toContain('https://demo.example.test/member-a');
    expect(rendered).toContain('내 브리핑');
    expect(rendered).not.toContain('다른 회원 카드');
    expect(rendered).not.toContain('다른 회원 브리핑');
    const boardRequest = requests.find((request) => new URL(request.url).pathname === '/v1/board');
    expect(boardRequest).toBeDefined();
    expect(boardRequest?.init?.credentials).toBe('include');
    expect(new Headers(boardRequest?.init?.headers).has('authorization')).toBe(false);
    expect(requests.every((request) => request.init?.credentials === 'include')).toBe(true);
    await act(async () => tree.unmount());
  });

  test('renders five board columns, member briefing content and deployed result URL', () => {
    const briefing: BriefingCard = { id: 'brief-1', memberId: 'member-a', day: '2026-11-09', topics: [{ title: '강의 노트', summary: '핵심 내용' }], todos: ['앱 제안'] };
    const html = renderToStaticMarkup(<MemberMiniBoardView
      briefings={[briefing]}
      cards={[card('proposed'), card('approved'), card('developing'), card('testing'), { ...card('deployed'), publicUrl: 'https://demo.example.test' }]}
      refreshedAt="오후 4:00" loading={false} error={null} onRefresh={() => {}} />);
    for (const label of ['내 미니 보드', '제안', '승인', '개발 중', '시험', '배포됨', '오늘의 브리핑', '강의 노트', 'run 1234']) {
      expect(html).toContain(label);
    }
    expect(html).toContain('https://demo.example.test');
    expect(html).toContain('href="/app/member/invite/"');
    expect(html).not.toContain('운영자 전용');
  });

  test('MEMBER-BOARD-WEBCHAT-ENTRY: the board header leads with one same-origin web-chat entry', () => {
    const html = renderToStaticMarkup(<MemberMiniBoardView briefings={[]} cards={[]}
      refreshedAt={null} loading={false} error={null} onRefresh={() => {}} />);
    const links = [...html.matchAll(/<a [^>]*href="([^"]+)"[^>]*>([^<]*)</g)].map(match => [match[1], match[2]]);
    expect(links[0]).toEqual(['/app/chat/', '웹채팅 시작']); // Primary entry first, before the invite link.
    expect(html.match(/data-member-webchat-entry/g)).toHaveLength(1);
  });

  test('APP-VERSION-HISTORY-LIVE: renders one-line summary, thumbnail key, trigger labels and installed versionId match', async () => {
    const fp1 = 'a'.repeat(64);
    const fp2 = 'b'.repeat(64);
    const versions: AppVersionHistoryItem[] = [
      {
        appId: 'lecture-scrap', versionId: 'v-live-2', eventId: 'evt-2', occurredAt: '2026-12-01T10:00:00.000Z',
        environment: 'live', fingerprint: fp2, receiptId: 'rec-2', trigger: 'deploy', summary: '운영 배포 체크포인트',
        thumbnailObjectKey: `apps/lecture-scrap/versions/v-live-2/${fp2}/rec-2.png`,
      },
      {
        appId: 'lecture-scrap', versionId: 'v-sim-1', eventId: 'evt-1', occurredAt: '2026-12-01T09:00:00.000Z',
        environment: 'simulation', fingerprint: fp1, receiptId: 'rec-1', trigger: 'agent-turn', summary: '에이전트 초안 생성',
        thumbnailObjectKey: `apps/lecture-scrap/versions/v-sim-1/${fp1}/rec-1.png`,
      },
    ];
    const html = renderToStaticMarkup(<MemberMiniBoardView
      briefings={[]} cards={[]} versions={versions} installedVersionId="v-live-2"
      refreshedAt="오후 4:00" loading={false} error={null} onRefresh={() => {}} />);
    for (const expected of [
      '내 앱 버전 기록', 'v-live-2', '현재 설치본', '배포', '운영 배포 체크포인트',
      `apps/lecture-scrap/versions/v-live-2/${fp2}/rec-2.png`,
      'v-sim-1', '에이전트 턴', '에이전트 초안 생성',
      'data-version-id="v-live-2"', 'data-installed-match="true"',
      'data-version-id="v-sim-1"', 'data-installed-match="false"',
    ]) {
      expect(html).toContain(expected);
    }

    // Screen fetches GET /v1/apps/:appSlug/versions with cookie credentials and drops cross-app or tampered rows.
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const path = new URL(String(input)).pathname;
      if (path === '/v1/members') return Response.json({ member: { id: 'member-a' }, appSlot: { appSlug: 'lecture-scrap' } });
      if (path === '/v1/members/owner') return Response.json({ memberId: 'member-a', appSlug: 'lecture-scrap' });
      if (path === '/v1/board') return Response.json({ cards: [] });
      if (path === '/v1/briefings') return Response.json({ briefings: [] });
      if (path === '/v1/apps/lecture-scrap/versions') {
        return Response.json({
          versions: [
            versions[0],
            { ...versions[1], appId: 'other-app' },
            { ...versions[1], thumbnailObjectKey: 'apps/lecture-scrap/versions/tampered/wrong.png' },
          ],
        });
      }
      return new Response(null, { status: 404 });
    }) as typeof fetch;
    const api = createMemberMiniBoardApi('https://nexus.example.test/', fetchImpl, () => ({
      addEventListener() {}, close() {},
    }) as unknown as EventSource);
    let tree!: ReactTestRenderer;
    await act(async () => { tree = create(<MemberMiniBoardScreen api={api} />); await flushEffects(); });
    const rendered = JSON.stringify(tree.toJSON());
    expect(rendered).toContain('운영 배포 체크포인트');
    expect(rendered).toContain('현재 설치본');
    expect(rendered).not.toContain('에이전트 초안 생성');
    await act(async () => tree.unmount());
  });

  test('a board that cannot be read says so in one sentence, keeps the code folded and offers another try', async () => {
    let calls = 0;
    const api = createMemberMiniBoardApi('https://nexus.example.test/', (async () => { calls += 1; return new Response(null, { status: 503 }); }) as unknown as typeof fetch,
      () => ({ addEventListener() {}, close() {} }) as unknown as EventSource);
    let tree!: ReactTestRenderer;
    await act(async () => { tree = create(<MemberMiniBoardScreen api={api} />); await flushEffects(); });
    const alert = tree.root.findByProps({ role: 'alert' });
    expect(alert.findAllByType('p')[0]!.children.join('')).toBe('보드를 불러오지 못했습니다. 잠시 뒤 다시 시도해 주세요.');
    expect(alert.findByType('details').findByType('code').children.join('')).toBe('HTTP 503');
    await act(async () => { tree.root.findAllByType('button').find((button) => button.children.includes('다시 시도'))!.props.onClick(); await flushEffects(); });
    expect(calls).toBe(2);
    await act(async () => tree.unmount());
  });
});
