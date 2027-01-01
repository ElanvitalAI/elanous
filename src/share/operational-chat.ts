// SHARE-INTO-CHAT-AND-ROOM — is this a chat of the computer's own work? The same list the desktop's chat column reads.
import policy from '../../graphs/policies/desktop-menu-tree.yaml';
import { isOperationalSession, isProgramBrief, parseDesktopMenuTree, type DesktopSessionFacts } from '../maturity/desktop-menu-tree.js';

const tree = parseDesktopMenuTree(policy);
export const operationalChat = (chat: DesktopSessionFacts): boolean => isOperationalSession(tree, chat);
export const programBrief = (chat: { readonly source: string; readonly title: string }): boolean => isProgramBrief(tree, chat);
