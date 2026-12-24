'use client';

// DESKTOP-CHAT-RICH-WIDGETS round 2 — «Download xlsx»: the sheet as shown (edits included) saved as an Excel workbook with
// real number cells. SheetJS loads on the click, not with the chat.

import { useState } from 'react';
import type { Sheet } from '@/lib/rich-widgets';
import { useWords } from '@/lib/screen-words';
import { sheetToXlsx, XLSX_MEDIA } from '@/lib/workbook';

export function DownloadXlsx({ sheet, rows, withTotals }: { sheet: Sheet; rows: string[][]; withTotals: boolean }) {
  const t = useWords();
  const [busy, setBusy] = useState(false);
  const onClick = async () => {
    setBusy(true);
    try {
      const bytes = await sheetToXlsx(sheet, rows, withTotals);
      const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: XLSX_MEDIA }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `${sheet.name.replace(/\.(csv|tsv|xlsx|xls)$/i, '').replace(/ · /g, ' - ')}.xlsx`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } finally { setBusy(false); }
  };
  return <button type="button" data-elanous-sheet-download-xlsx="" disabled={busy} onClick={() => void onClick()} className="underline underline-offset-2">{t('Download xlsx')}</button>;
}
