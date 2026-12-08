'use client';

// DESKTOP-AGENT-DROPDOWN (대표 12-06 16:1x «아이콘이 있는 드롭다운 · 분할하자마자 아이콘이 있는 codex · claude · eln 이 보이게») — the
// picture of each launcher (graphs/policies/desktop-terminal-launchers.yaml `icon`), drawn the same on the agent menu and the
// new pane's tiles.
import { Code2, Infinity as InfinityIcon, Rocket, Sparkles, SquareTerminal, type LucideIcon } from 'lucide-react';
import type { LauncherIconName } from '../../../../../src/maturity/desktop-terminal-launchers';

const ICONS: Record<LauncherIconName, LucideIcon> = { sparkles: Sparkles, code: Code2, rocket: Rocket, infinity: InfinityIcon, terminal: SquareTerminal };

export function LauncherIcon({ name, className }: { name: LauncherIconName | undefined; className?: string }) {
  const Icon = ICONS[name ?? 'terminal'] ?? SquareTerminal;
  return <Icon aria-hidden="true" data-launcher-icon={name ?? 'terminal'} className={className ?? 'h-4 w-4'} />;
}
