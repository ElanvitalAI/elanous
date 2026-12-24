export interface CommandItem { label: string; href: string; shortcut?: string; kind: 'navigation' | 'project' | 'decision' | 'utility' }

export function commandItems(
  menu: readonly { label: string; route: string; accelerator?: string }[],
  projects: readonly { id: string; name: string }[],
  decisions: readonly { id: string; title: string; options: readonly { id: string; label: string }[] }[],
): CommandItem[] {
  return [
    ...menu.map(item => ({ label: item.label, href: item.route, shortcut: item.accelerator, kind: 'navigation' as const })),
    ...projects.map(item => ({ label: item.name, href: `/chat/?project=${encodeURIComponent(item.id)}`, kind: 'project' as const })),
    ...decisions.filter(item => item.options.length > 0).map(item => ({ label: item.title, href: `/home/#decision-${encodeURIComponent(item.id)}`, kind: 'decision' as const })),
  ];
}

export function filterCommands(items: readonly CommandItem[], query: string): CommandItem[] {
  const q = query.trim().toLocaleLowerCase();
  return items.filter(item => `${item.label} ${item.kind}`.toLocaleLowerCase().includes(q));
}

export function nextAttention(items: readonly CommandItem[], current: string): CommandItem | null {
  const decisions = items.filter(item => item.kind === 'decision');
  if (!decisions.length) return null;
  const index = decisions.findIndex(item => item.href === current);
  return decisions[(index + 1) % decisions.length] ?? null;
}

/** The palette key as this computer shows it: «⌘K» on a Mac · «Ctrl+K» elsewhere (Windows · Linux) — from navigator.platform
 *  (or the user agent when the platform is empty). 12-12 Windows onboarding run: «Search ⌘K» on a Windows PC. */
export function paletteKeyLabel(platform: string): string {
  return /mac|iphone|ipad/i.test(platform) ? '⌘K' : 'Ctrl+K';
}
