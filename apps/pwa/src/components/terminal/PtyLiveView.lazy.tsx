'use client';

import dynamic from 'next/dynamic';
import type { TerminalViewProps } from './TerminalView';

type PtyLiveViewProps = Omit<Extract<TerminalViewProps, { mode: 'attach' }>, 'mode'>;

// TERM1: PtyLiveView imports xterm statically; keeping it behind the same lazy boundary as XtermView keeps xterm off /term's first HTML.
const LazyPtyLiveView = dynamic<PtyLiveViewProps>(
  () => import('./TerminalView').then((module) => function AttachTerminal(props: PtyLiveViewProps) {
    return <module.TerminalView {...props} mode="attach" />;
  }),
  {
    ssr: false,
    loading: ({ error, retry }) => (
      <div className="flex h-full min-h-0 w-full items-center justify-center bg-[var(--term-bg,#0d0c08)] text-sm text-[var(--term-fg,#e9e3d4)]" role={error ? 'alert' : 'status'}>
        {error ? (
          <div className="flex flex-col items-center gap-2">
            <span>터미널을 불러오지 못했습니다.</span>
            <button type="button" className="rounded border border-[#e9e3d4]/50 px-3 py-1 hover:bg-white/10" onClick={retry}>
              다시 시도
            </button>
          </div>
        ) : '터미널 연결 중…'}
      </div>
    ),
  },
);

export function PtyLiveViewLazy(props: PtyLiveViewProps) {
  return <LazyPtyLiveView {...props} />;
}
