/** jsQR (the QR decoder the account page's scanner falls back to without BarcodeDetector). */
declare module "jsqr" {
  export interface QRCode {
    data: string;
  }
  export default function jsQR(
    data: Uint8ClampedArray,
    width: number,
    height: number,
    options?: {
      inversionAttempts?:
        | "dontInvert"
        | "onlyInvert"
        | "attemptBoth"
        | "invertFirst";
    },
  ): QRCode | null;
}
