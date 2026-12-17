import { useEffect, useState } from 'react';
import { useOptionalDaemon } from '@/components/providers/DaemonProvider';
import { debugLog } from '@/lib/debug';
import type { StageLink } from '@/lib/stage-link';
import { organMoves, stageApi, stageOrganToFollow } from '@/lib/elan-stage-client';
import type { OrganSummary } from '@/lib/work-canvas';
import { foldStage, initialStage, type StagePolicy, type StageState } from '../../../../../src/work-canvas/elan-stage';

interface StageFeed { state: StageState; policy: StagePolicy | null; animateFrom: number; lastLineAt: number; stale: boolean }

/**
 * One subscription per stage: the organs list (long-poll) → the organ of this project → its events (long-poll).
 * DESKTOP-SIDE-PANEL-WORK: inside the desktop app (`organLink`) the list is read even with no project, and every organ start /
 * end on it goes out as a «live» / «dissolved» link — the side panel's Work tab follows real organs, not only this chat's bloom.
 */
export function useStageFeed(project: string | null, organLink: ((link: StageLink) => void) | null, selected: string | null, enabled: boolean): StageFeed {
  const client = useOptionalDaemon()?.client;
  const [feed, setFeed] = useState<StageFeed>({ state: initialStage(), policy: null, animateFrom: 1, lastLineAt: 0, stale: false });
  useEffect(() => {
    if (!enabled || !client || (!project && !organLink && !selected)) return;
    const ac = new AbortController();
    (async () => {
      const policy = (await stageApi.policy(client)).policy;
      setFeed((f) => ({ ...f, policy }));
      let version: number | null = null;
      let first = true;
      let closed: { organ: string; after: number; state: StageState } | null = null;
      let seen: Map<string, boolean> | null = null;
      let closedAt: string | null = null;
      // A failed read waits feed.retryMs before the next one (the daemon restarting · the network gone) — never a tight loop.
      const pause = () => new Promise<void>((done) => { const t = setTimeout(done, policy.feed.retryMs); ac.signal.addEventListener('abort', () => { clearTimeout(t); done(); }); });
      while (!ac.signal.aborted) {
        let list;
        try { list = await stageApi.organs(client, version, ac.signal); }
        catch (e) {
          if (ac.signal.aborted) return;
          setFeed((f) => ({ ...f, stale: true }));
          debugLog('desktop.stage', { error: e instanceof Error ? e.message : String(e) });
          await pause();
          continue;
        }
        version = list.version;
        if (organLink) {
          const moves = organMoves(seen, list.organs);
          seen = moves.seen;
          for (const o of moves.started) organLink({ kind: 'live', organ: o });
          for (const o of moves.dissolved) organLink({ kind: 'dissolved', organ: o });
          if (moves.started.length || moves.dissolved.length) debugLog('desktop.stage', { started: moves.started, dissolved: moves.dissolved });
        }
        const target = selected ? list.organs.find(o => o.organ === selected) : null;
        const organ: OrganSummary | null | undefined = selected && !target?.dissolved ? target : stageOrganToFollow(list.organs, project, closed ? { organ: closed.organ, lastAt: closedAt } : null);
        // An organ already running when the chat opened is caught up without replaying its old movements.
        const catchUp = first;
        first = false;
        // Lines a dissolved organ's runner appended after our last empty read (memory.saved) wake the list: fold that tail.
        const tail = closed && list.organs.find((o) => o.organ === closed!.organ && o.dissolved && (o.lastSeq ?? 0) > closed!.after);
        if (!organ && tail && closed) {
          try {
            const read = await stageApi.events(client, closed.organ, closed.after, ac.signal);
            if (read.events.length) {
              const s = foldStage(read.events, policy, closed.state);
              closed = { organ: closed.organ, after: read.lastSeq, state: s };
              setFeed((f) => ({ ...f, state: s, policy, lastLineAt: Date.now(), stale: false }));
            }
          } catch (e) {
            if (ac.signal.aborted) return;
            debugLog('desktop.stage', { organ: closed.organ, error: e instanceof Error ? e.message : String(e) });
          }
          continue;
        }
        if (!organ) continue;
        let after = 0;
        let state = initialStage();
        let page = 0;
        while (!ac.signal.aborted) {
          let read;
          try { read = await stageApi.events(client, organ.organ, after, ac.signal); }
          catch (e) {
            if (ac.signal.aborted) return;
            setFeed((f) => ({ ...f, stale: true }));
            debugLog('desktop.stage', { organ: organ.organ, error: e instanceof Error ? e.message : String(e) });
            await pause();
            continue;
          }
          if (read.events.length) {
            state = foldStage(read.events, policy, state);
            after = read.lastSeq;
            const s = state;
            const from = catchUp && page === 0 ? s.nextEffect : undefined;
            setFeed((f) => ({ state: s, policy, animateFrom: from ?? (f.state.organ === s.organ ? f.animateFrom : 1), lastLineAt: Date.now(), stale: false }));
            debugLog('desktop.stage', { organ: organ.organ, seq: s.lastSeq, phase: s.phase, effects: s.nextEffect - 1 });
            page += 1;
          }
          // A dissolved organ answers at once (done): read the lines its runner still appends (memory.saved) until a page is empty.
          if (read.done && !read.events.length) break;
          // CUSTOMER-REHEARSAL-1208 D5 — an organ that never dissolves (its runner died) must not hold the stage: a newer run of
          // this project takes it (the person's own pick stays). Checked on a quiet page (no new lines for one long-poll), so a
          // working organ costs no extra read.
          if (!selected && !read.done && !read.events.length) {
            try {
              const now = await stageApi.organs(client, null, ac.signal);
              const newer = stageOrganToFollow(now.organs, project, { organ: organ.organ, lastAt: organ.lastAt });
              if (newer && newer.organ !== organ.organ) { version = null; break; }
            } catch { /* the next page re-checks */ }
          }
        }
        closed = { organ: organ.organ, after, state };
        closedAt = organ.lastAt;
      }
    })().catch((e) => { if (!ac.signal.aborted) { setFeed((f) => ({ ...f, stale: true })); debugLog('desktop.stage', { error: e instanceof Error ? e.message : String(e) }); } });
    return () => ac.abort();
  }, [client, project, organLink, selected, enabled]);
  return feed;
}
