// CLI-LAZY-IMPORT — leaf: the drill's short SSH alias ↔ host-local hq.hostName pairs. promote.ts re-exports it; readers that
// only need the names (release checklist evidence host match) import this leaf, not the promotion web.
export const hostNamesFor = (host: string): string[] => host === 'msb1' ? ['msb1', 'MacStudioB1']
  : host === 'mshq' ? ['mshq', 'Joosungui-MacStudio']
  : host === 'mbp' ? ['mbp', 'MacBookProM5'] : [host];
