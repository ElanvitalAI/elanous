'use client';

import { Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import { BotDetail } from './BotDetail';

function SelectedBot() { const params = useSearchParams(); return <BotDetail id={params.get('id') ?? ''} autoSetup={params.get('secretary') === '1'} />; }
export default function BotDetailPage() { return <Suspense fallback={null}><SelectedBot /></Suspense>; }
