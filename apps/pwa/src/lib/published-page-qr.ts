import QRCode from 'qrcode';

/** Generates a self-contained QR image for a published page; phones do not need a second service. */
export function publishedPageQrDataUrl(url: string): Promise<string> {
  return QRCode.toDataURL(url, { margin: 2, width: 220 });
}
