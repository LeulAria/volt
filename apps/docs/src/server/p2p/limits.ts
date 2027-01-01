import { type Kysely, sql } from "kysely";
import type { P2pDatabase } from "./schema.ts";

/**
 * Rate limits kept in the database, so every serverless instance counts the same events. A fixed
 * window per key: simpler than a sliding one and within a factor of two of it at the edge.
 */

export interface LimitState {
  count: number;
  /** Seconds until the window ends (0 when it already has). */
  retryAfter: number;
}

export async function limitState(
  db: Kysely<P2pDatabase>,
  key: string,
  windowMs: number,
  now: number,
): Promise<LimitState> {
  const row = await db
    .selectFrom("p2p_limit")
    .select(["window_start", "count"])
    .where("key", "=", key)
    .executeTakeFirst();
  if (!row || Number(row.window_start) <= now - windowMs)
    return { count: 0, retryAfter: 0 };
  return {
    count: Number(row.count),
    retryAfter: Math.max(
      1,
      Math.ceil((Number(row.window_start) + windowMs - now) / 1000),
    ),
  };
}

/** Whether `key` is at its limit now; when it is, `retryAfter` says for how long. */
export async function limitBlocked(
  db: Kysely<P2pDatabase>,
  key: string,
  limit: number,
  windowMs: number,
  now: number,
): Promise<LimitState | undefined> {
  const state = await limitState(db, key, windowMs, now);
  return state.count >= limit ? state : undefined;
}

/** Counts `n` events for `key`, starting a new window when the last one ended. */
export async function limitHit(
  db: Kysely<P2pDatabase>,
  key: string,
  windowMs: number,
  now: number,
  n = 1,
): Promise<void> {
  const ended = now - windowMs;
  await sql`INSERT INTO p2p_limit (key, window_start, count) VALUES (${key}, ${now}, ${n})
    ON CONFLICT (key) DO UPDATE SET
      count = CASE WHEN p2p_limit.window_start <= ${ended} THEN ${n} ELSE p2p_limit.count + ${n} END,
      window_start = CASE WHEN p2p_limit.window_start <= ${ended} THEN ${now} ELSE p2p_limit.window_start END`.execute(
    db,
  );
}
