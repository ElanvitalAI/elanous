'use client';

// ONE-LEFT-MENU — the one column at the left of the app window. Every page and both views draw this same one; nothing in it moves
// when the page changes, and an icon keeps its place when the menu is folded or opened.
import { PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import { NoticeBell } from '@/components/notices/NoticeBell';
import { useKeysHere, useWords } from '@/lib/screen-words';
import { leftMenuWidth } from '@/lib/left-menu';
import { SidebarNav } from './SidebarNav';
import { RailTitleSpace } from './WindowTitleLine';

interface Props {
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly listRef: (place: HTMLElement | null) => void;
  readonly footRef: (place: HTMLElement | null) => void;
}

export function LeftMenu({ open, onToggle, listRef, footRef }: Props) {
  const t = useWords(), keys = useKeysHere();
  const Icon = open ? PanelLeftClose : PanelLeftOpen;
  const name = `${t(open ? 'Fold the menu' : 'Open the menu')} (${keys('⌘⇧J')})`;
  return (
    <aside data-el="desktop.menu" data-menu-open={open ? 'true' : 'false'} style={{ width: open ? leftMenuWidth.open : leftMenuWidth.folded }}
      className="flex min-h-0 shrink-0 flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground">
      <RailTitleSpace />
      <div className="shrink-0 px-2 pt-1.5">
        <button type="button" data-el="desktop.side.left.toggle" aria-expanded={open} aria-label={name} title={name} onClick={onToggle}
          className="flex h-7 w-[calc(47px-1rem)] items-center rounded-md pl-[calc(14.5px-0.5rem)] text-sidebar-foreground/70 hover:bg-sidebar-accent hover:text-sidebar-foreground">
          <Icon className="h-[18px] w-[18px] shrink-0" strokeWidth={1.75} aria-hidden="true" />
        </button>
      </div>
      <div className="min-h-0 flex-1">
        <SidebarNav compact={!open} listPlace={<div ref={listRef} data-el="desktop.menu.list" className="min-h-0 flex-1" />}
          foot={<div className={open ? 'flex flex-row-reverse items-center gap-1' : 'flex flex-col items-start gap-1'}><div ref={footRef} className="contents" /><NoticeBell variant={open ? 'menu' : 'menu-folded'} /></div>} />
      </div>
    </aside>
  );
}
