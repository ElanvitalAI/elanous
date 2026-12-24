import { parse } from 'yaml';
import pack from '../../graphs/policies/browser-chat-approval.yaml';

// Next supplies YAML text; Bun and the desktop bundle supply the parsed pack.
const policy = (typeof pack === 'string' ? parse(pack) : pack) as { timeout_ms?: unknown };
if (typeof policy.timeout_ms !== 'number' || !Number.isSafeInteger(policy.timeout_ms) || policy.timeout_ms <= 0) {
  throw new Error('browser chat approval policy: timeout_ms must be a positive integer');
}
export const BROWSER_CHAT_APPROVAL_TIMEOUT_MS = policy.timeout_ms;
