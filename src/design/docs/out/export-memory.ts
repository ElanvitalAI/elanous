import { receiverOffers, type ExportReceiver } from '../../../../apps/pwa/src/lib/design/export-receivers.js';

/** Storage is supplied by the caller, so read and write failures remain visible. */
export interface ReceiverStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function projectKey(project: string): string {
  if (!project.trim()) throw new Error('Project is required');
  return `design.export.receiver:${encodeURIComponent(project)}`;
}

export function saveExportReceiver(storage: ReceiverStorage, project: string, receiver: ExportReceiver): void {
  if (!receiverOffers.some(offer => offer.receiver === receiver)) throw new Error('Unknown receiver');
  storage.setItem(projectKey(project), receiver);
}

export function loadExportReceiver(storage: ReceiverStorage, project: string): ExportReceiver | null {
  const value = storage.getItem(projectKey(project));
  return receiverOffers.find(offer => offer.receiver === value)?.receiver ?? null;
}
