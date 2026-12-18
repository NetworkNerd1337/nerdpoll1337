import qrcode from "qrcode-generator";

/** A QR code as a GIF data URL, drawn in the browser. The secret never leaves the page. */
export function qrDataUrl(text: string): string {
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  return qr.createDataURL(5, 2);
}
