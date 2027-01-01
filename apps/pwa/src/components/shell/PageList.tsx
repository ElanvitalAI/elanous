'use client';

// ONE-LEFT-MENU — the list that belongs to a page (conversations, terminals, rooms …). In the app window it stands in the left menu, under
// the names, and is folded away with it (it stays mounted). Where there is no such menu (a web page, the phone) it is a column of the page.
import type { ComponentPropsWithoutRef } from 'react';
import { createPortal } from 'react-dom';
import { useLeftMenu } from '@/lib/left-menu';

export function PageList({ children, ...column }: ComponentPropsWithoutRef<'aside'>) {
  const menu = useLeftMenu();
  if (!menu) return <aside {...column}>{children}</aside>;
  return menu.listPlace && createPortal(<div data-page-list className="flex h-full min-h-0 flex-col [&_nav]:bg-transparent">{children}</div>, menu.listPlace);
}
