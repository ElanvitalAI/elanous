// The Design rail opens Canvas. Board lists the active project's boards and Check opens design review.

import Link from 'next/link';

export type DesignTab = 'canvas' | 'board' | 'check';

export const DESIGN_TABS: readonly { readonly id: DesignTab; readonly label: string; readonly href: string }[] = [
  { id: 'canvas', label: 'Canvas', href: '/design' },
  { id: 'board', label: 'Board', href: '/design/board' },
  { id: 'check', label: 'Check', href: '/design-check' },
];

export function DesignTabs({ active }: { readonly active: DesignTab }) {
  return (
    <nav data-el="design.tabs" aria-label="Design" className="mx-auto flex max-w-5xl gap-1 border-b border-border px-6 pt-4">
      {DESIGN_TABS.map((tab) => (
        <Link
          key={tab.id}
          href={tab.href as never}
          data-el={`design.tabs.${tab.id}`}
          aria-current={tab.id === active ? 'page' : undefined}
          className={tab.id === active
            ? '-mb-px border-b-2 border-foreground px-3 py-2 text-sm font-semibold'
            : 'px-3 py-2 text-sm text-muted-foreground hover:text-foreground'}
        >
          {tab.label}
        </Link>
      ))}
    </nav>
  );
}
