/**
 * Copied from apps/volt-web/src/shared/bytes.mjs, identity.mjs and handshake.mjs (only what the
 * control plane needs: base64url, device ids, signature checks, the control-plane proof, device
 * names and the protocol constants). Keep them in step with those files: the browser client and
 * the desktop's peer bridge sign with the originals, so any change in a format breaks them.
 */

const subtle = globalThis.crypto.subtle;
const ECDSA = { name: "ECDSA", namedCurve: "P-256" };
const SIGN = { name: "ECDSA", hash: "SHA-256" };
const encoder = new TextEncoder();

//#region bytes.mjs

export function utf8(text: string): Uint8Array {
  return encoder.encode(text);
}

export function concat(...parts: Uint8Array[]): Uint8Array {
  let size = 0;
  for (const part of parts) size += part.length;
  const out = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** Base64url without padding. */
export function b64u(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

/** Decodes base64url. Throws on anything that is not base64url. */
export function unb64u(text: string): Uint8Array {
  if (typeof text !== "string" || !/^[A-Za-z0-9_-]*$/.test(text)) {
    throw new Error("not base64url");
  }
  const binary = atob(
    text.replace(/-/g, "+").replace(/_/g, "/") +
      "=".repeat((4 - (text.length % 4)) % 4),
  );
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

/** A length-prefixed field (u16), so no two different field lists hash alike. */
export function lengthPrefixed(field: Uint8Array): Uint8Array {
  if (field.length > 0xffff) throw new Error("field too long");
  const out = new Uint8Array(2 + field.length);
  out[0] = field.length >> 8;
  out[1] = field.length & 0xff;
  out.set(field, 2);
  return out;
}

//#endregion

//#region identity.mjs

/** An uncompressed P-256 point: 0x04, X, Y. */
export const PUBLIC_KEY_BYTES = 65;
export const SIGNATURE_BYTES = 64;
export const DEVICE_ID_PATTERN = /^[A-Za-z0-9_-]{22}$/;

export async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await subtle.digest("SHA-256", bytes as BufferSource));
}

export function importPublicKey(raw: Uint8Array): Promise<CryptoKey> {
  if (raw.length !== PUBLIC_KEY_BYTES || raw[0] !== 4) {
    throw new Error("not a P-256 public key");
  }
  return subtle.importKey("raw", raw as BufferSource, ECDSA, true, ["verify"]);
}

/** The id of the device that holds `publicKey`: the first 16 bytes of its SHA-256, base64url. */
export async function deviceIdOf(publicKey: Uint8Array): Promise<string> {
  return b64u((await sha256(publicKey)).subarray(0, 16));
}

/** @param publicKeyText base64url of the raw public key */
export async function deviceIdMatches(
  id: string,
  publicKeyText: string,
): Promise<boolean> {
  try {
    return (
      DEVICE_ID_PATTERN.test(id) &&
      id === (await deviceIdOf(unb64u(publicKeyText)))
    );
  } catch {
    return false;
  }
}

/** r||s, 64 bytes, as WebCrypto makes and checks them. */
export async function verify(
  publicKey: Uint8Array,
  signature: Uint8Array,
  message: Uint8Array,
): Promise<boolean> {
  if (signature.length !== SIGNATURE_BYTES) return false;
  try {
    return await subtle.verify(
      SIGN,
      await importPublicKey(publicKey),
      signature as BufferSource,
      message as BufferSource,
    );
  } catch {
    return false;
  }
}

/**
 * The message a device signs to prove to the control plane that it holds its key: bound to the
 * purpose, the account-independent device id and a nonce the server chose for this one use.
 */
export function controlPlaneProof(
  purpose: "register" | "signal",
  deviceId: string,
  nonce: string,
): Uint8Array {
  return concat(
    utf8(`volt-web/1 ${purpose}`),
    new Uint8Array([0]),
    lengthPrefixed(utf8(deviceId)),
    lengthPrefixed(utf8(nonce)),
  );
}

//#endregion

//#region handshake.mjs

export const PEER_PROTOCOL_VERSION = 1;
/** How long a QR code can be used. */
export const PAIRING_TTL_MS = 5 * 60_000;

const NAME_MAX = 80;
// biome-ignore lint/suspicious/noControlCharactersInRegex: strips control characters on purpose
const CONTROL_CHARACTERS = /[\x00-\x1f\x7f]/g;

/** A device name as shown in lists: printable, one line, bounded. */
export function cleanName(value: unknown, fallback: string): string {
  const text =
    typeof value === "string"
      ? value
          .replace(CONTROL_CHARACTERS, " ")
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, NAME_MAX)
      : "";
  return text || fallback;
}

//#endregion
