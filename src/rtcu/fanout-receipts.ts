export interface DeviceReceipt {
  device: string;
  status: 'done' | 'needs-human' | 'failed' | 'no-answer';
  run: string;
  at: string;
}

/** Only explicitly requested devices belong on the card. Missing answers stay visible. */
export function fanoutCard(asked: readonly string[], got: readonly DeviceReceipt[]): {
  status: 'done' | 'needs-human' | 'failed'; line: string; rows: DeviceReceipt[];
} {
  const rows = [...new Set(asked)].map(device => {
    const matches = got.filter(receipt => receipt.device === device);
    // Conflicting or duplicate answers cannot be counted as a confirmed success.
    if (matches.length > 1) return { device, status: 'failed' as const, run: '', at: '' };
    return matches[0] ?? { device, status: 'no-answer' as const, run: '', at: '' };
  });
  const done = rows.filter(row => row.status === 'done').length;
  const status = !rows.length || rows.some(row => row.status === 'failed' || row.status === 'no-answer')
    ? 'failed' : rows.some(row => row.status === 'needs-human') ? 'needs-human' : 'done';
  const attention = rows.filter(row => row.status !== 'done');
  const line = `${done}/${rows.length} devices completed.` +
    (attention.length ? ` Attention: ${attention.map(row => `${row.device}: ${row.status}`).join('; ')}.` : '') +
    (!rows.length ? ' No devices selected.' : '');
  return { status, line, rows };
}
