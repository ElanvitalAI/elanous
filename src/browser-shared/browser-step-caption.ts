export function stepCaption(step: { action: string; target?: string; irreversible?: boolean; secret?: boolean }): string {
  if (step.irreversible) return 'Waiting for you';
  const action = step.action.trim();
  const verb = action ? action[0]!.toUpperCase() + action.slice(1) : 'Working';
  const target = step.secret ? '' : (step.target ?? '').replace(/\s+/g, ' ').trim();
  return target ? `${verb} "${target.replace(/["\r\n]/g, '')}"` : verb;
}
