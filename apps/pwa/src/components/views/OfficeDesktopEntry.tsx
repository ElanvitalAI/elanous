'use client';
import { useState } from 'react';
import { chatCardLabel } from '../../../../../src/domains/chat-card';
import type { OfficeDataSource } from '../../lib/office-data';
import { GraphRunTabPanel } from './GraphRunView';

/** Desktop Home widget opens the standard view@1 tab host; the data source is the SimKit injection boundary. */
export function OfficeDesktopEntry({ source }: { source: OfficeDataSource }) {
  const [open, setOpen] = useState(false);
  return <div data-office-entry="">
    <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>{chatCardLabel('view.office.title')}</button>
    {open && <GraphRunTabPanel requests={[{ view: 'office', params: {} }]} resolveRun={() => null} officeSource={source} />}
  </div>;
}
