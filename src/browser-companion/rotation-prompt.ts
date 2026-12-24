export interface PendingRotation { site: string; since: string }

export function pendingPrompt(
  pending: readonly PendingRotation[],
  event: { kind: 'visit' | 'fill-failed'; site: string } | { kind: 'app-start' },
  shown: ReadonlySet<string>,
): { sites: string[]; ask: string } | null {
  const sites = [...new Set(pending.map(({ site }) => site))].filter(site =>
    !shown.has(site) && (event.kind === 'app-start' || event.site === site));
  if (!sites.length) return null;
  return { sites, ask: sites.map(site => `Did you change the password on ${site}?`).join('\n') };
}
