import { join } from 'node:path';
import { openMsgStore } from '../../msg/msg-store.js';

/** The incident latch and GUARDIAN mail live in one SQLite transaction: a crash cannot split them. */
export function recordFileWatcherMemory(root: string, host: string, reading: { gb: number; uptime: string }, thresholdGb: number): 'alerted' | 'suppressed' | 'recovered' {
  const store = openMsgStore(join(root, 'msg', 'messages.db'));
  try {
    store.db.exec('CREATE TABLE IF NOT EXISTS homeostasis_file_watcher_alerts (host TEXT PRIMARY KEY, active INTEGER NOT NULL)');
    return store.db.transaction(() => {
      const previous = store.db.query('SELECT active FROM homeostasis_file_watcher_alerts WHERE host = ?').get(host) as { active: number } | null;
      if (reading.gb <= thresholdGb) {
        store.db.query('DELETE FROM homeostasis_file_watcher_alerts WHERE host = ?').run(host);
        return 'recovered' as const;
      }
      if (previous?.active === 1) return 'suppressed' as const;
      const mail = store.post({ from: 'RUN-DOCTOR', to: 'GUARDIAN', kind: 'info', intent: 'info',
        body: `[File watcher memory] ${host}: fseventsd top MEM ${reading.gb.toFixed(2)} GB exceeds ${thresholdGb} GB. Uptime: ${reading.uptime}` }, { dedupe: false });
      if (mail.id <= 0) throw new Error('GUARDIAN alert was not delivered');
      store.db.query('INSERT INTO homeostasis_file_watcher_alerts (host, active) VALUES (?, 1)').run(host);
      return 'alerted' as const;
    }).immediate();
  } finally { store.close(); }
}
