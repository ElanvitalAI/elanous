// Read the certificate presented on the wire. This monitor never changes a certificate or DNS record.
import { connect } from 'node:tls';
import { isIP } from 'node:net';
import type { LookupFunction } from 'node:net';
import { Database } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

export interface CertificateTarget { host: string; port?: number; renewal: string }
// Public entry points: see web-relay, HQ-MOVE-SERVICES and MANUAL-production-operations.
export const certificateTargets: readonly CertificateTarget[] = [
  { host: 'relay.elanous.ai', renewal: 'Caddy DNS-01 (Route 53)' },
  { host: 'api.elanous.ai', renewal: 'Unknown; inspect the member server Caddy configuration' },
  { host: 'elanous.ai', renewal: 'Vercel managed certificate' },
  { host: 'pub.elanous.ai', renewal: 'Caddy automatic certificate' },
];

export function readCertificate(target: CertificateTarget, lookup?: LookupFunction): Promise<{ expires: string; fingerprint: string }> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: target.host, port: target.port ?? 443, ...(isIP(target.host) ? {} : { servername: target.host }), ...(lookup ? { lookup } : {}), rejectUnauthorized: false });
    socket.setTimeout(5000, () => socket.destroy(new Error('TLS certificate read timed out')));
    socket.once('error', reject);
    socket.once('secureConnect', () => {
      const cert = socket.getPeerCertificate();
      socket.destroy();
      const time = Date.parse(cert.valid_to ?? '');
      if (!Number.isFinite(time) || !cert.fingerprint256) { reject(new Error('TLS peer returned no usable certificate')); return; }
      resolve({ expires: new Date(time).toISOString(), fingerprint: cert.fingerprint256 });
    });
  });
}

/** Called from the serialized guardian pulse. A failed read remains visible and is retried next pulse. */
export async function watchCertificates(root: string, targets: readonly CertificateTarget[], now: Date,
  post: (key: string, to: string, body: string) => number | null, lookup?: LookupFunction): Promise<void> {
  mkdirSync(root, { recursive: true });
  const db = new Database(join(root, 'certificate-watch.sqlite'), { create: true });
  db.run('CREATE TABLE IF NOT EXISTS checked (target TEXT PRIMARY KEY, at INTEGER NOT NULL)');
  try {
    for (const target of targets) {
      const id = `${target.host}:${target.port ?? 443}`;
      const previous = db.query('SELECT at FROM checked WHERE target = ?').get(id) as { at: number } | null;
      if (previous && now.getTime() >= previous.at && now.getTime() - previous.at < 86400000) continue;
      try {
        const cert = await readCertificate(target, lookup);
        const remaining = Date.parse(cert.expires) - now.getTime();
        const threshold = [3, 7, 21].find(days => remaining <= days * 86400000);
        if (threshold !== undefined) {
          const key = `certificate-expiry:${id}:${cert.fingerprint}:${threshold}`;
          if (post(key, 'OP', `Certificate ${id} expires ${cert.expires}; renewal: ${target.renewal} (${threshold}-day warning).`) === null) continue;
        }
        db.run('INSERT INTO checked(target, at) VALUES (?, ?) ON CONFLICT(target) DO UPDATE SET at=excluded.at', [id, now.getTime()]);
      } catch (error) {
        post(`certificate-read:${id}:${now.toISOString().slice(0, 10)}`, 'OP', `Certificate read failed for ${id}: ${String(error)}`);
      }
    }
  } finally { db.close(); }
}
