import type { SessionMeta } from './index.js';

/**
 * Whose words stand in a chat. A chat that is not in the list, or has no owner written down, is the person's of this computer. One that a member opened is
 * not; nor is one that came back from its file alone (chat-list-file.ts): whether a member wrote in it is not known, and stays unknown.
 */
export const isAnothersChat = (meta: Pick<SessionMeta, 'ownerMemberId' | 'ownerUnknown'> | undefined): boolean => !!meta?.ownerMemberId || meta?.ownerUnknown === true;
