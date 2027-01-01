import type { Generated, Kysely } from "kysely";

/**
 * The tables of Volt over P2P (docs/volt/p2p-getvolt.md §2–§4). They live in the site's database
 * next to Better Auth's, and hold no chats, code, offers, answers or candidates beyond the two
 * minutes a signaling message waits for its device.
 */

/** Better Auth's user table, read only: who a desktop token belongs to. */
export interface P2pUserTable {
  id: string;
  name: string;
  email: string;
  image: string | null;
}

/** A desktop's bearer token, stored as the sha256 hex of the token. */
export interface P2pSessionTable {
  hash: string;
  user_id: string;
  device_id: string | null;
  created_at: number;
  expires_at: number;
  last_seen_at: number;
}

export interface P2pDeviceTable {
  id: string;
  user_id: string;
  public_key: string;
  name: string;
  kind: string;
  platform: string | null;
  created_at: number;
  last_seen_at: number | null;
  signal_seen_at: number | null;
  revoked_at: number | null;
}

export interface P2pPairingTable {
  id: string;
  user_id: string;
  desktop_id: string;
  created_at: number;
  expires_at: number;
  claimed_by: string | null;
  claimed_at: number | null;
}

/** Register and signal nonces: two minutes, single use, bound to the session that asked. */
export interface P2pChallengeTable {
  nonce: string;
  session_key: string;
  purpose: string;
  device_id: string | null;
  expires_at: number;
}

/** Desktop sign-in codes: two minutes, single use, bound to the PKCE challenge. */
export interface P2pGrantTable {
  code: string;
  user_id: string;
  challenge: string;
  expires_at: number;
}

export interface P2pSignalTokenTable {
  hash: string;
  user_id: string;
  device_id: string;
  expires_at: number;
}

export interface P2pMessageTable {
  id: Generated<number>;
  user_id: string;
  to_device: string;
  from_device: string | null;
  body: string;
  created_at: number;
}

export interface P2pAuditTable {
  id: Generated<number>;
  at: number;
  user_id: string | null;
  device_id: string | null;
  source: string | null;
  event: string;
  detail: string | null;
}

/**
 * Rate limit counters (a fixed window per key). Serverless instances share no memory, so the
 * limits that protect secrets are counted here.
 */
export interface P2pLimitTable {
  key: string;
  window_start: number;
  count: number;
}

export interface P2pDatabase {
  user: P2pUserTable;
  p2p_session: P2pSessionTable;
  p2p_device: P2pDeviceTable;
  p2p_pairing: P2pPairingTable;
  p2p_challenge: P2pChallengeTable;
  p2p_grant: P2pGrantTable;
  p2p_signal_token: P2pSignalTokenTable;
  p2p_message: P2pMessageTable;
  p2p_audit: P2pAuditTable;
  p2p_limit: P2pLimitTable;
}

/** Creates the p2p tables and their indexes. Idempotent: every statement is IF NOT EXISTS. */
export async function migrateP2p(db: Kysely<P2pDatabase>): Promise<void> {
  const s = db.schema;
  await s
    .createTable("p2p_session")
    .ifNotExists()
    .addColumn("hash", "text", (c) => c.primaryKey())
    .addColumn("user_id", "text", (c) => c.notNull())
    .addColumn("device_id", "text")
    .addColumn("created_at", "integer", (c) => c.notNull())
    .addColumn("expires_at", "integer", (c) => c.notNull())
    .addColumn("last_seen_at", "integer", (c) => c.notNull())
    .execute();
  await s
    .createTable("p2p_device")
    .ifNotExists()
    .addColumn("id", "text", (c) => c.primaryKey())
    .addColumn("user_id", "text", (c) => c.notNull())
    .addColumn("public_key", "text", (c) => c.notNull())
    .addColumn("name", "text", (c) => c.notNull())
    .addColumn("kind", "text", (c) => c.notNull())
    .addColumn("platform", "text")
    .addColumn("created_at", "integer", (c) => c.notNull())
    .addColumn("last_seen_at", "integer")
    .addColumn("signal_seen_at", "integer")
    .addColumn("revoked_at", "integer")
    .execute();
  await s
    .createTable("p2p_pairing")
    .ifNotExists()
    .addColumn("id", "text", (c) => c.primaryKey())
    .addColumn("user_id", "text", (c) => c.notNull())
    .addColumn("desktop_id", "text", (c) => c.notNull())
    .addColumn("created_at", "integer", (c) => c.notNull())
    .addColumn("expires_at", "integer", (c) => c.notNull())
    .addColumn("claimed_by", "text")
    .addColumn("claimed_at", "integer")
    .execute();
  await s
    .createTable("p2p_challenge")
    .ifNotExists()
    .addColumn("nonce", "text", (c) => c.primaryKey())
    .addColumn("session_key", "text", (c) => c.notNull())
    .addColumn("purpose", "text", (c) => c.notNull())
    .addColumn("device_id", "text")
    .addColumn("expires_at", "integer", (c) => c.notNull())
    .execute();
  await s
    .createTable("p2p_grant")
    .ifNotExists()
    .addColumn("code", "text", (c) => c.primaryKey())
    .addColumn("user_id", "text", (c) => c.notNull())
    .addColumn("challenge", "text", (c) => c.notNull())
    .addColumn("expires_at", "integer", (c) => c.notNull())
    .execute();
  await s
    .createTable("p2p_signal_token")
    .ifNotExists()
    .addColumn("hash", "text", (c) => c.primaryKey())
    .addColumn("user_id", "text", (c) => c.notNull())
    .addColumn("device_id", "text", (c) => c.notNull())
    .addColumn("expires_at", "integer", (c) => c.notNull())
    .execute();
  await s
    .createTable("p2p_message")
    .ifNotExists()
    .addColumn("id", "integer", (c) => c.primaryKey().autoIncrement())
    .addColumn("user_id", "text", (c) => c.notNull())
    .addColumn("to_device", "text", (c) => c.notNull())
    .addColumn("from_device", "text")
    .addColumn("body", "text", (c) => c.notNull())
    .addColumn("created_at", "integer", (c) => c.notNull())
    .execute();
  await s
    .createTable("p2p_audit")
    .ifNotExists()
    .addColumn("id", "integer", (c) => c.primaryKey().autoIncrement())
    .addColumn("at", "integer", (c) => c.notNull())
    .addColumn("user_id", "text")
    .addColumn("device_id", "text")
    .addColumn("source", "text")
    .addColumn("event", "text", (c) => c.notNull())
    .addColumn("detail", "text")
    .execute();
  await s
    .createTable("p2p_limit")
    .ifNotExists()
    .addColumn("key", "text", (c) => c.primaryKey())
    .addColumn("window_start", "integer", (c) => c.notNull())
    .addColumn("count", "integer", (c) => c.notNull())
    .execute();

  const indexes: Array<[string, keyof P2pDatabase, string[]]> = [
    ["p2p_session_user", "p2p_session", ["user_id"]],
    ["p2p_session_device", "p2p_session", ["device_id"]],
    ["p2p_device_user", "p2p_device", ["user_id", "created_at"]],
    ["p2p_pairing_user", "p2p_pairing", ["user_id", "expires_at"]],
    ["p2p_signal_token_device", "p2p_signal_token", ["device_id"]],
    ["p2p_message_to", "p2p_message", ["to_device", "id"]],
    ["p2p_message_created", "p2p_message", ["created_at"]],
    ["p2p_audit_user", "p2p_audit", ["user_id", "id"]],
  ];
  for (const [name, table, columns] of indexes) {
    await s
      .createIndex(name)
      .ifNotExists()
      .on(table)
      .columns(columns)
      .execute();
  }
}
