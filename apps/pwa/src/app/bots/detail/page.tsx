'use client';

import { Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import { BotDetail } from './BotDetail';

/** A bot is there to be talked to: its page opens on its chats. */
function SelectedBot() { const params = useSearchParams(); return <BotDetail id={params.get('id') ?? ''} autoSetup={params.get('secretary') === '1'} opensOn="Chat" />; }
export default function BotDetailPage() { return <Suspense fallback={null}><SelectedBot /></Suspense>; }
