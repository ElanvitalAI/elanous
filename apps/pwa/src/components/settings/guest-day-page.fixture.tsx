// Browser fixture: the real Settings card and daemon context; only the outside transport is supplied by the scene.
import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { DaemonContext } from '../providers/DaemonProvider';
import { GuestDayCard } from './GuestDayCard';

const client = { fetchResponse: (path: string, init?: RequestInit) => fetch(path, { ...init, headers: { ...init?.headers, authorization: 'Bearer scene-owner-key' } }) };
createRoot(document.getElementById('root')!).render(createElement(DaemonContext.Provider, { value: { client, config: { baseUrl: '', token: '' } } as never }, createElement(GuestDayCard)));
