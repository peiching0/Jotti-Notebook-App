/**
 * Test harness for database-level (RLS) tests.
 *
 * Applies the real migrations in `supabase/migrations` to a disposable,
 * in-process PostgreSQL (PGlite) after a minimal Supabase bootstrap, so the
 * policies themselves are exercised. Each `createTestDb()` call returns an
 * isolated database.
 *
 * Usage:
 *   const t = await createTestDb();
 *   const alice = await t.createUser("alice@example.com");
 *   const bob = await t.createUser("bob@example.com");
 *   const rows = await t.asUser(alice, (q) => q.query("select * from notebooks"));
 *   await t.close();
 *
 * Requirements: 10.1, 10.6 (share resolution and revocation under RLS).
 */

import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = path.resolve(HERE, "../../supabase/migrations");
const BOOTSTRAP_SQL = path.resolve(HERE, "bootstrap.sql");

/** Minimal query surface handed to test code. */
export interface Queryable {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
}

export interface TestDb {
  /** Raw PGlite handle (superuser; bypasses RLS). */
  db: PGlite;
  /** Superuser queries that bypass RLS, for seeding and assertions. */
  admin: Queryable;
  /** Insert a user into auth.users; the profile row is created by trigger. */
  createUser(email: string, displayName?: string): Promise<string>;
  /**
   * Run `fn` in one transaction as the `authenticated` role with the given
   * user's JWT claims. If `fn` throws, the transaction rolls back, so a
   * rejected statement leaves no partial changes.
   */
  asUser<T>(userId: string, fn: (q: Queryable) => Promise<T>): Promise<T>;
  /** Same as asUser but as the unauthenticated `anon` role. */
  asAnon<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

/** Names of migration files, applied in lexical (timestamp) order. */
export function listMigrationFiles(): string[] {
  return readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort()
    .map((f) => path.join(MIGRATIONS_DIR, f));
}

export async function createTestDb(): Promise<TestDb> {
  const db = new PGlite();

  await db.exec(readFileSync(BOOTSTRAP_SQL, "utf8"));
  for (const file of listMigrationFiles()) {
    try {
      await db.exec(readFileSync(file, "utf8"));
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(`Migration ${path.basename(file)} failed: ${reason}`);
    }
  }

  const admin: Queryable = {
    async query<T>(sql: string, params?: unknown[]) {
      const result = await db.query<T>(sql, params);
      return result.rows;
    },
  };

  async function runAs<T>(
    role: "authenticated" | "anon",
    claims: Record<string, unknown>,
    fn: (q: Queryable) => Promise<T>
  ): Promise<T> {
    return db.transaction(async (tx) => {
      // Role names are fixed literals, never user input.
      await tx.exec(`set local role ${role}`);
      await tx.query("select set_config('request.jwt.claims', $1, true)", [
        JSON.stringify(claims),
      ]);
      return fn({
        async query<R>(sql: string, params?: unknown[]) {
          const result = await tx.query<R>(sql, params);
          return result.rows;
        },
      });
    });
  }

  return {
    db,
    admin,
    async createUser(email, displayName) {
      const meta = displayName ? { display_name: displayName } : {};
      const rows = await admin.query<{ id: string }>(
        "insert into auth.users (email, raw_user_meta_data) values ($1, $2::jsonb) returning id",
        [email, JSON.stringify(meta)]
      );
      return rows[0].id;
    },
    asUser(userId, fn) {
      return runAs("authenticated", { sub: userId, role: "authenticated" }, fn);
    },
    asAnon(fn) {
      return runAs("anon", { role: "anon" }, fn);
    },
    close() {
      return db.close();
    },
  };
}
