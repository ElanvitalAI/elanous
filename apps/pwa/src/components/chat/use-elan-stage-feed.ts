import { useEffect, useState } from 'react';
import { useOptionalDaemon } from '@/components/providers/DaemonProvider';
import { debugLog } from '@/lib/debug';
import type { StageLink } from '@/lib/stage-link';
import { organMoves, stageApi } from '@/lib/elan-stage-client';
import type { WorkFetcher } from '@/lib/work-canvas';
import { foldStage, initialStage, type StagePolicy, type StageState } from '../../../../../src/work-canvas/elan-stage';

interface StageFeed { state: StageState; policy: StagePolicy | null; animateFrom: number; lastLineAt: number; stale: boolean }
const EMPTY = (): StageFeed => ({ state: initialStage(), policy: null, animateFrom: 1, lastLineAt: 0, stale: false });

/** A read is repeated until the page leaves; a failed one waits feed.retryMs (the service restarting · the network gone), never a tight loop. */
async function follow(client: WorkFetcher, signal: AbortSignal, failed: () => void, read: (policy: StagePolicy) => Promise<boolean>): Promise<void> {
  let policy: StagePolicy | null = null;
  while (!signal.aborted) {
    try {
      policy ??= (await stageApi.policy(client)).policy;
      if (!(await read(policy))) return;
    } catch (e) {
      if (signal.aborted) return;
      failed();
      debugLog('desktop.stage', { error: e instanceof Error ? e.message : String(e) });
      if (!policy) return;
      const { retryMs } = policy.feed;
      await new Promise<void>((done) => { const t = setTimeout(done, retryMs); signal.addEventListener('abort', () => { clearTimeout(t); done(); }, { once: true }); }); // wait-reason: the service did not answer; a short rest before it is asked again
    }
  }
}

/**
 * The run the person opened (`organ`), line by line (long-poll). Nobody opened one = no read.
 * DESKTOP-SIDE-PANEL-WORK: inside the desktop app (`organLink`) the list of organs is read too, and every start / end on it goes out
 * as a «live» / «dissolved» link — the side panel's Work tab follows real organs, whatever this chat shows.
 */
export function useStageFeed(organLink: ((link: StageLink) => void) | null, organ: string | null, enabled: boolean): StageFeed {
  const client = useOptionalDaemon()?.client;
  const [feed, setFeed] = useState<StageFeed>(EMPTY);
  useEffect(() => {
    if (!enabled || !client || !organLink) return;
    const ac = new AbortController();
    let version: number | null = null;
    let seen: Map<string, boolean> | null = null;
    void follow(client, ac.signal, () => {}, async () => {
      const list = await stageApi.organs(client, version, ac.signal);
      version = list.version;
      const moves = organMoves(seen, list.organs);
      seen = moves.seen;
      for (const o of moves.started) organLink({ kind: 'live', organ: o });
      for (const o of moves.dissolved) organLink({ kind: 'dissolved', organ: o });
      if (moves.started.length || moves.dissolved.length) debugLog('desktop.stage', { started: moves.started, dissolved: moves.dissolved });
      return true;
    });
    return () => ac.abort();
  }, [client, organLink, enabled]);
  useEffect(() => {
    if (!enabled || !client || !organ) return;
    const ac = new AbortController();
    let state = initialStage();
    let after = 0;
    void follow(client, ac.signal, () => setFeed((f) => ({ ...f, stale: true })), async (policy) => {
      const read = await stageApi.events(client, organ, after, ac.signal);
      if (read.events.length) {
        const first = after === 0;
        state = foldStage(read.events, policy, state);
        after = read.lastSeq;
        const s = state;
        // The stage is opened in the middle of a run: it is caught up without replaying its old movements.
        setFeed((f) => ({ state: s, policy, animateFrom: first ? s.nextEffect : f.animateFrom, lastLineAt: Date.now(), stale: false }));
        debugLog('desktop.stage', { organ, seq: s.lastSeq, phase: s.phase, effects: s.nextEffect - 1 });
      }
      // A run that is over is read until a page is empty.
      return !read.done || read.events.length > 0;
    });
    return () => { ac.abort(); setFeed(EMPTY()); };
  }, [client, organ, enabled]);
  return feed;
}
