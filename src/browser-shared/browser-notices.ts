import policy from '../../graphs/policies/browser-page-interaction.yaml';
import type { Cdp } from './browser-agent-actions.js';
import { BrowserActionError } from './browser-action-error.js';
import { referenceCdp } from './browser-references.js';

/** The same read-only ancestor classification drives ordering and the dismissal exception. */
export const NOTICE_CONTAINER = `(element) => {
  const markers = ${JSON.stringify(policy.notice_labels)};
  for (let node = element; node; node = node.parentElement || node.getRootNode?.()?.host) {
    const role = node.getAttribute('role');
    if (['dialog', 'alertdialog'].includes(role) || node.tagName === 'DIALOG' || node.getAttribute('aria-modal') === 'true') return node;
    const hints = [node.getAttribute('aria-label'), node.id, typeof node.className === 'string' ? node.className : ''].filter(Boolean).join(' ').toLowerCase();
    if (!['HTML', 'BODY'].includes(node.tagName) && markers.some(marker => hints.includes(marker))) return node;
  }
  return null;
}`;

export async function noticeButtonPriority(cdp: Cdp, nodes: readonly {
  nodeId: string; backendDOMNodeId?: number; ignored?: boolean; role?: { value?: unknown }; name?: { value?: unknown };
}[], max: number): Promise<Set<string>> {
  const labels = [...policy.dismiss_labels, ...policy.never_dismiss_labels];
  const candidates = nodes.filter(node => !node.ignored && node.backendDOMNodeId && node.role?.value === 'button'
    && labels.includes(String(node.name?.value ?? '').replace(/\s+/g, ' ').trim().toLowerCase())).slice(0, max);
  const found = await Promise.all(candidates.map(async node => {
    try {
      const result = await referenceCdp(cdp, node.backendDOMNodeId!)('Runtime.evaluate', {
        expression: `!!(${NOTICE_CONTAINER})(__elanousRefElement)`, returnByValue: true,
      });
      return (result.result as { value?: unknown } | undefined)?.value === true ? node.nodeId : undefined;
    } catch (error) {
      // An unavailable metadata probe may not cancel a handoff or release a stopped drive.
      if (error instanceof BrowserActionError && ['handed-off', 'human-space', 'takeover-required'].includes(error.code)) throw error;
      return undefined;
    }
  }));
  return new Set(found.filter((id): id is string => id !== undefined));
}
