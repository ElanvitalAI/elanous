import { isPaidStudioTool } from '../kit/studio-mcp/paid-policy.js';
import { browserApprovalWords } from '../browser-shared/browser-approval-words.js';

/** Options for the existing ACP permission request. Browser continuations never grant a standing permission. */
export function toolPermissionOptions(toolCallId: string, toolName: string, locale = 'en', everyTime = false, toolArgs?: Record<string, unknown>) {
  if (toolName === 'browser_box_consent') return [
    { optionId: `${toolCallId}-allow-once`, name: browserApprovalWords('Use Aside', locale), kind: 'allow_once' as const },
    { optionId: `${toolCallId}-reject-once`, name: browserApprovalWords('Not now', locale), kind: 'reject_once' as const },
  ];
  const file = toolName === 'desktop_browser_upload' || toolName === 'desktop_browser_downloads';
  const signIn = toolName === 'desktop_browser_fill_credential';
  const siteOpen = toolName === 'desktop_browser_open';
  const browser = file || signIn || siteOpen || toolName === 'desktop_browser_steps' || toolName === 'desktop_browser_click' || toolName === 'desktop_browser_drag' || toolName === 'desktop_browser_type';
  const label = (text: string) => browser ? browserApprovalWords(text, locale) : text;
  const signedInSiteQuestion = siteOpen && (toolArgs?.siteOpenReason === 'signed-in-text' || (toolArgs?.browserConfirmation as { allowAlways?: unknown } | undefined)?.allowAlways === false);
  const confirmation = toolArgs?.browserConfirmation;
  if (confirmation && typeof confirmation === 'object' && !Array.isArray(confirmation) && typeof (confirmation as { kind?: unknown }).kind === 'string' && (confirmation as { kind: string }).kind.endsWith('-choice')) {
    const choices = Array.isArray((confirmation as { choices?: unknown }).choices) ? (confirmation as { choices: unknown[] }).choices : [];
    return [
      ...choices.flatMap((item) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) return [];
        const choice = item as { id?: unknown; label?: unknown };
        return typeof choice.id === 'string' && typeof choice.label === 'string' ? [{ optionId: `${toolCallId}-choice-${choice.id}`, name: choice.label, kind: 'allow_once' as const }] : [];
      }),
      { optionId: `${toolCallId}-reject-once`, name: label('Not now'), kind: 'reject_once' as const },
    ];
  }
  return [
    { optionId: `${toolCallId}-allow-once`, name: label('Allow once'), kind: 'allow_once' as const },
    ...(signIn || (siteOpen && !signedInSiteQuestion) ? [{ optionId: `${toolCallId}-allow-always`, name: label('Always for this site'), kind: 'allow_always' as const }] : []),
    ...(!browser && !everyTime && !isPaidStudioTool(toolName) ? [{ optionId: `${toolCallId}-allow-always`, name: 'Allow always', kind: 'allow_always' as const }] : []),
    { optionId: `${toolCallId}-reject-once`, name: label(file || siteOpen ? 'Not now' : 'Reject'), kind: 'reject_once' as const },
  ];
}
