'use client';

import { useEffect, useRef, useState } from 'react';
import type { DaemonClient } from '@/lib/daemon-client';
import { GhosttyTerminal } from './ghostty/terminal';
import { ptySnapshotReplacement } from './pty-snapshot';

export function MissionTerminal({ client, path }: { client: DaemonClient; path: string }) {
  const host = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState('Connecting to mission terminal…');

  useEffect(() => {
    if (!host.current) return;
    const terminal = new GhosttyTerminal({ cols: 100, rows: 32, disableStdin: true });
    terminal.open(host.current);
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let previous: string | undefined;
    async function read() {
      try {
        const { screen } = await client.fetchJson<{ screen: string }>(path, { signal: controller.signal });
        if (controller.signal.aborted) return;
        if (previous !== screen) terminal.reset(ptySnapshotReplacement(screen));
        previous = screen;
        setStatus('');
      } catch {
        if (!controller.signal.aborted) setStatus('Mission terminal unavailable. Reconnecting…');
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(() => void read(), 800);
      }
    }
    void terminal.whenReady().then(() => {
      if (!controller.signal.aborted) void read();
    }).catch(() => {
      if (!controller.signal.aborted) setStatus('Could not load the terminal renderer.');
    });
    return () => { controller.abort(); clearTimeout(timer); terminal.dispose(); };
  }, [client, path]);

  return <div className="min-h-64 flex-1 overflow-auto bg-[var(--term-bg,#000)]" aria-label="Live mission terminal">
    {status && <p className="p-2 text-white" role="status">{status}</p>}
    <div ref={host} className="h-[32rem] min-w-[50rem]" />
  </div>;
}
