'use client';

// CHATS-HQ-CHATS-IN-MAC-LIST — while a chat of another computer lies beside the menu: it follows the menu when that is folded or opened, and any
// press in the menu that leads somewhere on this computer puts it away. What only opens or closes a part of the menu leaves it.
import { useEffect, useRef } from 'react';
import { usePathname } from 'next/navigation';
import { askOtherChats, menuEnd, useOtherComputer } from '@/lib/other-computers';

export function OtherComputerPane() {
  const open = useOtherComputer()?.open ?? null;
  const pathname = usePathname(), at = useRef(pathname);
  const lies = open !== null;
  useEffect(() => {
    if (at.current === pathname) return;
    at.current = pathname;
    if (lies) askOtherChats({ verb: 'back' });
  }, [pathname, lies]);
  useEffect(() => {
    if (!lies) return undefined;
    const press = (event: Event): void => {
      const target = event.target as Element | null, pressed = target?.closest?.('a,button');
      if (!pressed || pressed.hasAttribute('aria-expanded') || pressed.closest('[data-elanous-other-computer],[role="menu"],[role="dialog"]')) return;
      askOtherChats({ verb: 'back' });
    };
    document.addEventListener('click', press, true);
    const menu = document.querySelector('[data-el="desktop.menu"]');
    const watch = menu && typeof ResizeObserver === 'function' ? new ResizeObserver(() => askOtherChats({ verb: 'place', left: menuEnd() })) : null;
    if (menu) watch?.observe(menu);
    return () => { document.removeEventListener('click', press, true); watch?.disconnect(); };
  }, [lies]);
  return null;
}
