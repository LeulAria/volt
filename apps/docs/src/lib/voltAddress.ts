const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i;

/**
 * The address as a URL to open, or undefined when it is not an http(s) address. A bare host gets
 * https, or http when it is this computer. Used by the login form, the account page and the server.
 */
export function parseVoltAddress(input: string): URL | undefined {
  const text = input.trim();
  if (!text || /\s/.test(text)) return undefined;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text)
    ? text
    : `${LOCAL_HOST.test(text) ? "http" : "https"}://${text}`;
  try {
    const url = new URL(withScheme);
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    if (!url.hostname || url.username || url.password) return undefined;
    return url;
  } catch {
    return undefined;
  }
}
