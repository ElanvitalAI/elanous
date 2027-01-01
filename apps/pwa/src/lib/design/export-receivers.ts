/** A receiver is only available when an export writer has actually been shipped. */
export type ExportReceiver = 'pdf' | 'docx' | 'hwpx' | 'workbook';

export interface ReceiverOffer {
  receiver: ExportReceiver;
  available: boolean;
  status: '곧' | 'Available';
}

export const receiverOffers: readonly ReceiverOffer[] = [
  { receiver: 'pdf', available: false, status: '곧' },
  { receiver: 'docx', available: false, status: '곧' },
  { receiver: 'hwpx', available: false, status: '곧' },
  { receiver: 'workbook', available: true, status: 'Available' },
];

export function getReceiverOffer(receiver: ExportReceiver): ReceiverOffer | undefined {
  return receiverOffers.find(offer => offer.receiver === receiver);
}
