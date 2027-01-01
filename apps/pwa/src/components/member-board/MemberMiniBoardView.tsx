'use client';

import { useCallback, useEffect, useState } from 'react';
import { publishedPageQrDataUrl } from '@/lib/published-page-qr';
import { PageFrame } from '@/components/shell/PageFrame';
import { PlainError } from '@/components/shell/PlainError';
import { Button } from '@/components/ui/button';
import type { MiniBoardCard } from '@/lib/mini-board-projection';
import type { MemberMiniBoardApi, VerifiedMemberOwner } from '@/lib/member-mini-board-api';
import { MEMBER_WEBCHAT_LABEL, MEMBER_WEBCHAT_PATH } from '@/lib/member-webchat-entry';
import {
  APP_VERSION_TRIGGER_LABELS, MINI_BOARD_COLUMNS, msUntilNextSeoulMidnight, projectMemberBoardCards,
  recheckedBriefing, resolveInstalledVersionId, rowsForVerifiedMember, rowsFromApi, todayInSeoul, versionsForVerifiedApp,
  type AppVersionHistoryItem, type BriefingCard, type MemberBoardCard, type MemberBoardAttachment,
} from './member-board-model';

export function MemberMiniBoardView({
  briefings, cards, versions = [], installedVersionId = null, refreshedAt, loading, error, onRefresh, onTakeDown,
}: {
  briefings: readonly BriefingCard[];
  cards: readonly MemberBoardCard[];
  versions?: readonly AppVersionHistoryItem[];
  installedVersionId?: string | null;
  refreshedAt: string | null;
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
  onTakeDown?: (appSlug: string) => Promise<void>;
}) {
  const columns = projectMemberBoardCards(cards);
  const attachmentsById = new Map(cards.map(card => [card.id, card.attachments]));
  return <main className="mx-auto w-full max-w-7xl space-y-8 px-5 py-8 sm:px-8">
    <header className="flex flex-wrap items-end justify-between gap-4">
      <div>
        <p className="text-xs font-medium uppercase tracking-[0.18em] text-primary">내 작업</p>
        <h1 className="mt-2 text-2xl font-semibold tracking-tight">내 미니 보드 · 브리핑</h1>
        <p className="mt-2 text-sm text-muted-foreground">내 제안부터 배포까지의 상태와 오늘의 브리핑</p>
      </div>
      <div className="flex items-center gap-3 text-sm text-muted-foreground">
        <a href={MEMBER_WEBCHAT_PATH} data-member-webchat-entry
          className="rounded-lg bg-primary px-3 py-2 font-medium text-primary-foreground">{MEMBER_WEBCHAT_LABEL}</a>
        <a href="/app/member/invite/" className="rounded-lg border border-border bg-card px-3 py-2 font-medium text-foreground">내 초대 링크</a>
        {refreshedAt && <span>갱신 {refreshedAt}</span>}
        <button type="button" onClick={onRefresh} disabled={loading}
          className="rounded-lg border border-border bg-card px-3 py-2 font-medium text-foreground disabled:opacity-60">
          {loading ? '불러오는 중…' : '새로고침'}
        </button>
      </div>
    </header>

    {error && <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm">{error}</p>}

    <section aria-labelledby="briefings-heading" className="space-y-3">
      <div className="flex items-baseline justify-between gap-3">
        <h2 id="briefings-heading" className="text-lg font-semibold">오늘의 브리핑</h2>
        <span className="text-xs text-muted-foreground">{todayInSeoul()}</span>
      </div>
      {briefings.length === 0 ? <p className="rounded-xl border border-dashed border-border p-5 text-sm text-muted-foreground">오늘 등록된 브리핑이 없습니다.</p> :
        <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {briefings.map((briefing, index) => <li key={briefing.id ?? `${briefing.day ?? 'briefing'}-${index}`}>
            <article className="h-full space-y-3 rounded-xl border border-border bg-card p-4">
              <h3 className="font-semibold">{briefing.day ?? '브리핑'}</h3>
              {briefing.sourceScrapIds && <p className="break-all text-xs text-muted-foreground">브리핑 ID · {briefing.id}</p>}
              {!!briefing.sourceScrapIds?.length && <p className="break-all text-xs text-muted-foreground">출처 스크랩 · {briefing.sourceScrapIds.join(', ')}</p>}
              {briefing.sourceScrapIds && briefing.runId && <p className="break-all text-xs text-muted-foreground">run · {briefing.runId}</p>}
              {briefing.topics?.map((topic, topicIndex) => <div key={`${topic.title ?? 'topic'}-${topicIndex}`}>
                <p className="text-sm font-medium">{topic.title ?? '주제'}</p>
                {topic.summary && <p className="mt-1 whitespace-pre-wrap text-sm text-muted-foreground">{topic.summary}</p>}
              </div>)}
              {!!briefing.todos?.length && <ul className="space-y-1 border-t border-border pt-2 text-sm">
                {briefing.todos.map((todo, todoIndex) => <li key={todoIndex} className="text-muted-foreground">할 일 · {typeof todo === 'string' ? todo : todo.text ?? '미정'}</li>)}
              </ul>}
            </article>
          </li>)}
        </ul>}
    </section>

    <section aria-labelledby="mini-board-heading" className="space-y-3">
      <div className="flex items-baseline justify-between gap-3">
        <h2 id="mini-board-heading" className="text-lg font-semibold">내 미니 보드</h2>
        <span className="text-xs text-muted-foreground">{cards.length}개 카드 · 읽기 전용</span>
      </div>
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-5">
        {MINI_BOARD_COLUMNS.map((column) => {
          const rows = columns[column.id];
          return <section key={column.id} aria-label={`${column.label} 열`} className="min-w-0 space-y-2 rounded-xl border border-border bg-muted/20 p-3">
            <h3 className="flex items-center justify-between text-sm font-semibold">{column.label}<span className="text-xs text-muted-foreground">{rows.length}</span></h3>
            {rows.length === 0 && <p className="py-2 text-xs text-muted-foreground">카드 없음</p>}
            {rows.map((card) => <MemberMiniBoardCard key={card.taskId} card={card} attachments={attachmentsById.get(card.taskId)} onTakeDown={onTakeDown} />)}
          </section>;
        })}
      </div>
    </section>

    <section aria-labelledby="app-versions-heading" className="space-y-3">
      <div className="flex items-baseline justify-between gap-3">
        <h2 id="app-versions-heading" className="text-lg font-semibold">내 앱 버전 기록</h2>
        <span className="text-xs text-muted-foreground">
          {versions.length}개 체크포인트{installedVersionId ? ` · 설치본 ${installedVersionId}` : ''}
        </span>
      </div>
      {versions.length === 0 ? <p className="rounded-xl border border-dashed border-border p-5 text-sm text-muted-foreground">저장된 앱 버전 체크포인트가 없습니다.</p> :
        <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {versions.map((version) => {
            const isInstalled = installedVersionId !== null && version.versionId === installedVersionId;
            return <li key={`${version.eventId}-${version.versionId}`} data-version-id={version.versionId} data-installed-match={String(isInstalled)}>
              <article className="h-full space-y-2 rounded-xl border border-border bg-card p-4">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-foreground">{version.versionId}</span>
                  <div className="flex items-center gap-1.5">
                    <span className="rounded bg-muted px-2 py-0.5 text-muted-foreground">{APP_VERSION_TRIGGER_LABELS[version.trigger]}</span>
                    {isInstalled && <span className="rounded bg-primary/10 px-2 py-0.5 font-medium text-primary">현재 설치본</span>}
                  </div>
                </div>
                <p className="text-sm text-foreground">{version.summary}</p>
                <div className="rounded-lg border border-border/60 bg-muted/20 px-2.5 py-1.5 text-xs text-muted-foreground"
                  data-thumbnail-key={version.thumbnailObjectKey}>
                  <span className="font-medium text-foreground">썸네일</span> · <span className="break-all">{version.thumbnailObjectKey}</span>
                </div>
                <p className="text-xs text-muted-foreground">{version.environment} · {version.occurredAt}</p>
              </article>
            </li>;
          })}
        </ul>}
    </section>
  </main>;
}

function MemberMiniBoardCard({ card, attachments, onTakeDown }: { card: MiniBoardCard; attachments?: MemberBoardAttachment[]; onTakeDown?: (appSlug: string) => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [closed, setClosed] = useState(false);
  const [qrUrl, setQrUrl] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    if (!card.resultUrl) { setQrUrl(null); return () => { active = false; }; }
    void publishedPageQrDataUrl(card.resultUrl).then(value => { if (active) setQrUrl(value); }).catch(() => { if (active) setQrUrl(null); });
    return () => { active = false; };
  }, [card.resultUrl]);
  return <article className="space-y-2 rounded-lg border border-border bg-card p-3 text-sm">
    <h4 className="font-medium">{card.title}</h4>
    {card.summary && <p className="text-xs text-muted-foreground">{closed ? 'The published page is taken down.' : card.summary}</p>}
    {card.resultUrl && !closed && <div className="grid gap-3 sm:grid-cols-[1fr_220px]" data-published-card>
      <div><p className="text-xs font-medium text-muted-foreground">Live link</p><a href={card.resultUrl} target="_blank" rel="noreferrer" className="break-all font-medium text-primary underline-offset-4 hover:underline">{card.resultUrl} ↗</a>
        <div className="mt-3 overflow-hidden rounded-lg border bg-white p-2" style={{ width: 180, aspectRatio: '9 / 16' }}><iframe title="Phone preview of the published page" src={card.resultUrl} className="h-full w-full border-0" /></div>
      </div>
      {qrUrl && <img src={qrUrl} alt="QR code for the live page" width={220} height={220} />}
    </div>}
    {!!attachments?.length && <ul aria-label="카드 첨부" className="space-y-1 text-xs">
      {attachments.filter(item => /^https:\/\//.test(item.url)).map((item, index) =>
        <li key={`${item.sha256}-${index}`}><a href={item.url} target="_blank" rel="noreferrer"
          className="break-all font-medium text-primary underline-offset-4 hover:underline">{item.title} · {item.kind} ↗</a></li>)}
    </ul>}
    {card.runId && <p className="text-xs text-muted-foreground">run {card.runId.slice(0, 8)}</p>}
    {card.resultUrl && !closed && <button type="button" disabled={busy || !onTakeDown} onClick={() => {
      if (!onTakeDown || !card.taskId.startsWith('app-')) return;
      setBusy(true); void onTakeDown(card.taskId.slice('app-'.length)).then(() => setClosed(true)).finally(() => setBusy(false));
    }} className="rounded-lg border border-destructive/40 px-3 py-2 text-xs font-medium text-destructive disabled:opacity-60">{busy ? 'Taking it down…' : 'Take it down'}</button>}
    {closed && <p role="status" className="text-xs font-medium text-destructive">Taken down — this address is no longer available.</p>}
  </article>;
}

export function MemberMiniBoardScreen({ api }: { api: MemberMiniBoardApi | null }) {
  const [owner, setOwner] = useState<VerifiedMemberOwner | null>(null);
  const [briefings, setBriefings] = useState<BriefingCard[]>([]);
  const [cards, setCards] = useState<MemberBoardCard[]>([]);
  const [versions, setVersions] = useState<AppVersionHistoryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [detail, setDetail] = useState<string | null>(null);
  const [refreshedAt, setRefreshedAt] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const refresh = useCallback(() => setRefreshKey((value) => value + 1), []);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let active = true;
    const scheduleMidnightRefresh = () => {
      timer = setTimeout(() => {
        if (!active) return;
        refresh();
        scheduleMidnightRefresh();
      }, msUntilNextSeoulMidnight());
    };
    scheduleMidnightRefresh();
    return () => { active = false; clearTimeout(timer); };
  }, [refresh]);


  useEffect(() => {
    if (!api) { setLoading(false); return; }
    let active = true;
    setLoading(true);
    setError(null);
    setOwner(null);
    setCards([]);
    setBriefings([]);
    setVersions([]);
    setRefreshedAt(null);
    void api.getVerifiedOwner().then(async (verifiedOwner) => {
      const [board, briefingRows, versionRows] = await Promise.all([
        api.getBoard(),
        api.getBriefings(todayInSeoul(), verifiedOwner.appSlug),
        api.getAppVersions ? api.getAppVersions(verifiedOwner.appSlug).catch(() => ({ versions: [] })) : Promise.resolve({ versions: [] }),
      ]);
      if (!active) return;
      setOwner(verifiedOwner);
      setCards(rowsForVerifiedMember(rowsFromApi<MemberBoardCard>(board, 'cards'), verifiedOwner.memberId));
      setVersions(versionsForVerifiedApp(versionRows, verifiedOwner.appSlug));
      const listed = rowsForVerifiedMember(rowsFromApi<BriefingCard>(briefingRows, 'briefings'), verifiedOwner.memberId);
      const checked = await Promise.all(listed.map(async (briefing) => {
        if (!briefing.id || !api.getBriefing) return briefing;
        try { return recheckedBriefing(briefing, await api.getBriefing(briefing.id, verifiedOwner.appSlug), verifiedOwner.memberId); }
        catch { return briefing; }
      }));
      if (!active) return;
      setBriefings(checked);
      setRefreshedAt(new Date().toLocaleTimeString());
    }).catch((cause: unknown) => {
      if (active) {
        setOwner(null);
        setCards([]);
        setBriefings([]);
        setVersions([]);
        // Only a sentence of our own is said in the open; a program's words are folded under it.
        const said = cause instanceof Error && /[가-힣]/u.test(cause.message) ? cause.message : null;
        setError(said ?? '보드를 불러오지 못했습니다. 인터넷 연결을 보고 다시 시도해 주세요.');
        setDetail(!said ? String(cause) : cause instanceof Error && typeof cause.cause === 'string' ? cause.cause : null);
      }
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [api, refreshKey]);

  useEffect(() => {
    if (!api || !owner) return;
    try { return api.subscribe(owner.memberId, refresh); } catch { return; }
  }, [api, owner, refresh]);

  if (!api) return <main className="mx-auto max-w-3xl p-8"><p role="status">회원 보드 연결 설정을 확인해 주세요.</p></main>;
  if (!owner && loading) return <main className="mx-auto max-w-3xl p-8"><p role="status">회원 세션과 본인 앱 소유권을 확인하고 있습니다…</p></main>;
  if (!owner) return <main><PageFrame title="내 보드" lead="로그인한 회원 본인만 보드를 확인할 수 있습니다."
    actions={<Button type="button" variant="outline" onClick={refresh}>다시 시도</Button>}>
    {error && <PlainError raw={detail}>{error}</PlainError>}
  </PageFrame></main>;
  const installedVersionId = resolveInstalledVersionId(versions);
  return <MemberMiniBoardView briefings={briefings} cards={cards} versions={versions} installedVersionId={installedVersionId}
    refreshedAt={refreshedAt} loading={loading} error={error} onRefresh={refresh} onTakeDown={api.takeDownApp} />;
}
