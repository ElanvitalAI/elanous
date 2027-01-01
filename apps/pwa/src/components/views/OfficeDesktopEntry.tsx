'use client';
import { useState } from 'react';
import { chatCardLabel } from '../../../../../src/domains/chat-card';
import { useWords } from '@/lib/screen-words';
import type { OfficeDataSource } from '../../lib/office-data';
import { GraphRunTabPanel } from './GraphRunView';

/** Desktop Home widget opens the standard view@1 tab host; the data source is the SimKit injection boundary. */
export function OfficeDesktopEntry({ source }: { source: OfficeDataSource }) {
  const t = useWords();
  const [open, setOpen] = useState(false);
  return <div data-office-entry="" className="contents">
    <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>{t(chatCardLabel('view.office.title'))}</button>
    {open && <div className="w-full"><GraphRunTabPanel requests={[{ view: 'office', params: {} }]} resolveRun={() => null} officeSource={source} /></div>}
  </div>;
}
