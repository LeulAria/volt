/**
 * ICE servers for a signed-in device: STUN always, and Cloudflare TURN when the site has a TURN key
 * (CLOUDFLARE_TURN_KEY_ID + CLOUDFLARE_TURN_API_TOKEN). Cloudflare makes short-lived credentials
 * for each request; nothing is stored.
 */

export interface IceServer {
  urls: string[];
  username?: string;
  credential?: string;
}

export const DEFAULT_STUN = "stun:stun.cloudflare.com:3478";
export const ICE_TTL_SECONDS = 3600;

/** Port 53 is DNS: many networks block or mangle it, and browsers waste a gathering slot on it. */
const PORT_53 = /:53(?:[/?]|$)/;

function listOf(value: unknown): string[] {
  if (typeof value === "string") return [value];
  return Array.isArray(value)
    ? value.filter((url): url is string => typeof url === "string")
    : [];
}

export async function iceServers(
  env: Record<string, string | undefined>,
  fetchFn: typeof fetch,
  log: (message: string) => void,
): Promise<{ iceServers: IceServer[]; ttl: number }> {
  const ttl = ICE_TTL_SECONDS;
  const stun = (env.P2P_STUN?.trim() || DEFAULT_STUN)
    .split(/[\s,]+/)
    .filter(Boolean);
  const servers: IceServer[] = stun.length ? [{ urls: stun }] : [];
  const keyId = env.CLOUDFLARE_TURN_KEY_ID?.trim();
  const token = env.CLOUDFLARE_TURN_API_TOKEN?.trim();
  if (!keyId || !token) return { iceServers: servers, ttl };

  try {
    const response = await fetchFn(
      `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(keyId)}/credentials/generate-ice-servers`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ ttl }),
        signal: AbortSignal.timeout(5000),
      },
    );
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const body = (await response.json()) as { iceServers?: unknown };
    // An array of servers; the older endpoint answered with a single object.
    const raw = Array.isArray(body.iceServers)
      ? body.iceServers
      : body.iceServers
        ? [body.iceServers]
        : [];
    for (const entry of raw as Array<Record<string, unknown>>) {
      const urls = listOf(entry?.urls).filter((url) => !PORT_53.test(url));
      if (!urls.length) continue;
      servers.push({
        urls,
        ...(typeof entry.username === "string"
          ? { username: entry.username }
          : {}),
        ...(typeof entry.credential === "string"
          ? { credential: entry.credential }
          : {}),
      });
    }
  } catch (error) {
    log(
      `[p2p] Cloudflare TURN credentials failed, STUN only: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return { iceServers: servers, ttl };
}
