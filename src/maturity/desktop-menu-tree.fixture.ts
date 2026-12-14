import policy from '../../graphs/policies/desktop-menu-tree.yaml';
import { parseDesktopMenuTree } from './desktop-menu-tree';

// Shared by the per-feature desktop-menu-tree tests (core rail · chats · emoji rail) — one parse of the shipped policy.
export { policy };
export const tree = parseDesktopMenuTree(policy);
