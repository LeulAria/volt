import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { Client, Transaction } from "@libsql/client/web";
import {
  type CompiledQuery,
  type DatabaseConnection,
  type Dialect,
  type Driver,
  Kysely,
  type QueryResult,
  SqliteAdapter,
  SqliteIntrospector,
  SqliteQueryCompiler,
} from "kysely";
import { migrateP2p, type P2pDatabase } from "./p2p/schema.ts";

/**
 * The website's database: Better Auth's tables (user, session, account, verification) and the
 * site's own `site_volt` (a person's saved Volt addresses).
 *
 * Production is Turso (TURSO_DATABASE_URL + TURSO_AUTH_TOKEN) over HTTP, since Vercel has no disk
 * that survives a deploy. Without those, or with a `file:` URL, it is a SQLite file opened with
 * Node's own `node:sqlite`, so local development needs no native module.
 */

export interface SiteVoltTable {
  id: string;
  user_id: string;
  name: string;
  address: string;
  created_at: number;
}

export interface SiteDatabase {
  site_volt: SiteVoltTable;
}

const DEFAULT_URL = "file:./.data/site.db";

export function databaseUrl(): string {
  return process.env.TURSO_DATABASE_URL?.trim() || DEFAULT_URL;
}

/** Kysely over a libSQL client (the HTTP one, which runs anywhere `fetch` does). */
class LibsqlConnection implements DatabaseConnection {
  #transaction: Transaction | undefined;
  constructor(private readonly client: Client) {}

  async executeQuery<R>(query: CompiledQuery): Promise<QueryResult<R>> {
    const result = await (this.#transaction ?? this.client).execute({
      sql: query.sql,
      args: query.parameters as never,
    });
    return {
      insertId: result.lastInsertRowid,
      numAffectedRows: BigInt(result.rowsAffected),
      rows: result.rows as unknown as R[],
    };
  }

  async begin() {
    this.#transaction = await this.client.transaction("write");
  }
  async commit() {
    await this.#transaction?.commit();
    this.#transaction = undefined;
  }
  async rollback() {
    await this.#transaction?.rollback();
    this.#transaction = undefined;
  }
  // biome-ignore lint/correctness/useYield: libSQL has no cursor to stream from
  async *streamQuery<R>(): AsyncIterableIterator<QueryResult<R>> {
    throw new Error("libSQL does not stream query results");
  }
}

export function libsqlDialect(client: Client): Dialect {
  const driver: Driver = {
    init: async () => {},
    acquireConnection: async () => new LibsqlConnection(client),
    beginTransaction: (connection) => (connection as LibsqlConnection).begin(),
    commitTransaction: (connection) =>
      (connection as LibsqlConnection).commit(),
    rollbackTransaction: (connection) =>
      (connection as LibsqlConnection).rollback(),
    releaseConnection: async () => {},
    destroy: async () => client.close(),
  };
  return {
    createAdapter: () => new SqliteAdapter(),
    createDriver: () => driver,
    createIntrospector: (db) => new SqliteIntrospector(db),
    createQueryCompiler: () => new SqliteQueryCompiler(),
  };
}

async function createDialect(): Promise<Dialect> {
  const url = databaseUrl();
  if (url.startsWith("file:")) {
    if (process.env.VERCEL)
      throw new Error(
        "Set TURSO_DATABASE_URL and TURSO_AUTH_TOKEN: Vercel has no disk to keep a SQLite file on.",
      );
    const file = resolve(url.slice("file:".length));
    mkdirSync(dirname(file), { recursive: true });
    const { DatabaseSync } = await import("node:sqlite");
    const { NodeSqliteDialect } = await import(
      "@better-auth/kysely-adapter/node-sqlite-dialect"
    );
    const database = new DatabaseSync(file);
    database.exec(
      "PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;",
    );
    return new NodeSqliteDialect({ database });
  }
  const { createClient } = await import("@libsql/client/web");
  return libsqlDialect(
    createClient({ url, authToken: process.env.TURSO_AUTH_TOKEN?.trim() }),
  );
}

let dbPromise: Promise<Kysely<SiteDatabase>> | undefined;

/** The one connection of this server instance, with the site's own table created. */
export function getDb(): Promise<Kysely<SiteDatabase>> {
  dbPromise ??= (async () => {
    const db = new Kysely<SiteDatabase>({ dialect: await createDialect() });
    await db.schema
      .createTable("site_volt")
      .ifNotExists()
      .addColumn("id", "text", (c) => c.primaryKey())
      .addColumn("user_id", "text", (c) => c.notNull())
      .addColumn("name", "text", (c) => c.notNull())
      .addColumn("address", "text", (c) => c.notNull())
      .addColumn("created_at", "integer", (c) => c.notNull())
      .addUniqueConstraint("site_volt_user_address", ["user_id", "address"])
      .execute();
    await db.schema
      .createIndex("site_volt_user")
      .ifNotExists()
      .on("site_volt")
      .columns(["user_id", "created_at"])
      .execute();
    return db;
  })();
  dbPromise.catch(() => {
    dbPromise = undefined;
  });
  return dbPromise;
}

let p2pDbPromise: Promise<Kysely<P2pDatabase>> | undefined;

/**
 * The same connection with the Volt over P2P tables (src/server/p2p/schema.ts) created. Only the
 * /p2p/api routes ask for it, so the rest of the site does not pay for their migrations.
 */
export function getP2pDb(): Promise<Kysely<P2pDatabase>> {
  p2pDbPromise ??= (async () => {
    const db = (await getDb()) as unknown as Kysely<P2pDatabase>;
    await migrateP2p(db);
    return db;
  })();
  p2pDbPromise.catch(() => {
    p2pDbPromise = undefined;
  });
  return p2pDbPromise;
}
