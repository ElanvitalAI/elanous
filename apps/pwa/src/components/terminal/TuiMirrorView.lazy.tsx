'use client';

import dynamic from 'next/dynamic';

export const TuiMirrorViewLazy = dynamic(
  () => import('./TerminalView').then((module) => function MirrorTerminal(props: { sessionId: string }) {
    return <module.TerminalView {...props} mode="mirror" />;
  }),
  { ssr: false, loading: () => null },
);
