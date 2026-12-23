/** Interpret a graph receipt without treating an unfinished run as a successful unit. */
export function missionVerbReceiptExit(value: unknown): string {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 'invalid receipt';
  const record = value as Record<string, unknown>;
  const statuses = ['running', 'paused', 'cancelled', 'done', 'failed', 'budget-exceeded', 'awaiting-approval'];
  if (typeof record.status !== 'string' || !statuses.includes(record.status) || !Array.isArray(record.path) ||
      !record.path.length || !record.path.every(part => typeof part === 'string' && part.length > 0)) return 'invalid receipt';
  const exit = record.path.at(-1) as string;
  return exit === 'done' && record.status !== 'done' ? 'incomplete receipt' : exit;
}
