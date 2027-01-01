import { browserApprovalWords } from './browser-approval-words.js';

export function stepCaption(step: { action: string; target?: string; irreversible?: boolean; secret?: boolean; locale?: string }): string {
  if (step.irreversible) return browserApprovalWords('Waiting for you', step.locale ?? 'en');
  const action = step.action.trim();
  const verb = action ? action[0]!.toUpperCase() + action.slice(1) : 'Working';
  const target = step.secret ? '' : (step.target ?? '').replace(/\s+/g, ' ').trim();
  return target ? `${verb} "${target.replace(/["\r\n]/g, '')}"` : verb;
}
