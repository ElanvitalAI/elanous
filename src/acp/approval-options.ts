import { isPaidStudioTool } from '../kit/studio-mcp/paid-policy.js';
import { browserApprovalWords } from '../browser-shared/browser-approval-words.js';

/** Options for the existing ACP permission request. Browser continuations never grant a standing permission. */
export function toolPermissionOptions(toolCallId: string, toolName: string, locale = 'en') {
  const file = toolName === 'desktop_browser_upload' || toolName === 'desktop_browser_downloads';
  const signIn = toolName === 'desktop_browser_fill_credential';
  const browser = file || signIn || toolName === 'desktop_browser_click' || toolName === 'desktop_browser_drag' || toolName === 'desktop_browser_type';
  const label = (text: string) => browser ? browserApprovalWords(text, locale) : text;
  return [
    { optionId: `${toolCallId}-allow-once`, name: label('Allow once'), kind: 'allow_once' as const },
    ...(signIn ? [{ optionId: `${toolCallId}-allow-always`, name: label('Always for this site'), kind: 'allow_always' as const }] : []),
    ...(!browser && !isPaidStudioTool(toolName) ? [{ optionId: `${toolCallId}-allow-always`, name: 'Allow always', kind: 'allow_always' as const }] : []),
    { optionId: `${toolCallId}-reject-once`, name: label(file ? 'Not now' : 'Reject'), kind: 'reject_once' as const },
  ];
}
