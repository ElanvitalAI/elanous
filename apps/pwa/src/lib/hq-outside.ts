'use client';
// HQ-OUTSIDE-SCREENS — the app behind the headquarters' outside door (src/hq-door). The door writes two lines into the page: which parts
// are open, and which requests pass. So the menu is right at the first paint and nothing is asked that the door would refuse. At the
// headquarters itself neither line is there, and everything is as before.
import { useSyncExternalStore } from 'react';
import { isBareWebChatOrigin } from './daemon-config';
import { HQ_OUTSIDE_META, type DocumentHead, hqOutsideNow, metaContent } from './hq-outside-rules';

const subscribe = (): (() => void) => () => {};

/** The open parts, or null at the headquarters itself. */
export function useHqOutside(): readonly string[] | null {
  const said = useSyncExternalStore(subscribe, () => metaContent(HQ_OUTSIDE_META), () => null);
  return said === null ? null : said.split(',').filter(Boolean);
}

/** No WebSocket passes here: a chat is sent and read as a plain stream. */
export const noLiveLine = (doc?: DocumentHead): boolean => hqOutsideNow(doc) || isBareWebChatOrigin(doc);
