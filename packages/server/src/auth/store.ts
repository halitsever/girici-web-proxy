import { randomBytes } from "node:crypto";
import type { DatabaseSync, StatementSync } from "node:sqlite";
import type { LogoType } from "../brand/logo.ts";
import { digestsMatch, hashMcpToken, newMcpToken } from "./mcp-token.ts";
import { hashPassword, verifyPassword } from "./password.ts";

interface AdminRow {
  id: number;
  username: string;
  name: string;
  email: string;
  pw_hash: string;
  pw_salt: string;
  created_at: number;
}

export interface AdminInfo {
  id: number;
  username: string;
  name: string;
  email: string;
}

export interface NewAdmin {
  username: string;
  name: string;
  email: string;
  password: string;
}

let dummy: { hash: string; salt: string } | null = null;

/** A throwaway hash to check against when there is no real one, computed on first use. */
function dummyHash(): { hash: string; salt: string } {
  dummy ??= hashPassword(randomBytes(16).toString("hex"));
  return dummy;
}

/** Admin credentials and operator settings backed by SQLite. */
export class AuthStore {
  readonly #db: DatabaseSync;
  readonly #secretOverride: string | undefined;
  readonly #siteSecretOverride: string | undefined;
  // The gates read settings several times per proxied request, so each statement is compiled once.
  readonly #statements = new Map<string, StatementSync>();

  constructor(db: DatabaseSync, secretOverride?: string, options: { siteSecret?: string } = {}) {
    this.#db = db;
    this.#secretOverride = secretOverride;
    this.#siteSecretOverride = options.siteSecret;
  }

  close(): void {
    this.#db.close();
  }

  /** Throws when the database cannot be read. */
  ping(): void {
    this.#prepare("SELECT count(*) FROM settings").get();
  }

  hasAdmin(): boolean {
    return this.#adminRow() !== null;
  }

  admin(): AdminInfo | null {
    const row = this.#adminRow();
    return row ? { id: row.id, username: row.username, name: row.name, email: row.email } : null;
  }

  createAdmin(input: NewAdmin): AdminInfo {
    if (this.hasAdmin()) throw new Error("admin already exists");
    const { hash, salt } = hashPassword(input.password);
    const result = this.#prepare(
      "INSERT INTO admins (username, name, email, pw_hash, pw_salt, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    ).run(input.username, input.name, input.email, hash, salt, Date.now());
    return { id: Number(result.lastInsertRowid), username: input.username, name: input.name, email: input.email };
  }

  async verifyLogin(username: string, password: string): Promise<AdminInfo | null> {
    const row = this.#adminRow();
    if (!row || row.username !== username) {
      // An unknown name still pays for one scrypt, so the response time does not reveal the username.
      const dummy = dummyHash();
      await verifyPassword(password, dummy.hash, dummy.salt);
      return null;
    }
    if (!(await verifyPassword(password, row.pw_hash, row.pw_salt))) return null;
    return { id: row.id, username: row.username, name: row.name, email: row.email };
  }

  /** Confirms a signed-in admin's password before a sensitive change; an unknown id still runs scrypt. */
  async checkPassword(id: number, password: string): Promise<boolean> {
    const row = this.#adminRow();
    if (!row || row.id !== id) {
      const dummy = dummyHash();
      await verifyPassword(password, dummy.hash, dummy.salt);
      return false;
    }
    return verifyPassword(password, row.pw_hash, row.pw_salt);
  }

  updateProfile(id: number, name: string, email: string): void {
    this.#prepare("UPDATE admins SET name = ?, email = ? WHERE id = ?").run(name, email, id);
  }

  /**
   * Logs every device out; revocation also covers a fixed GIRICI_SESSION_SECRET, which cannot rotate. The MCP token
   * goes too, since whoever knew the old password could have made it.
   */
  changePassword(id: number, password: string): void {
    const { hash, salt } = hashPassword(password);
    // All or nothing: a new password with the old sessions still valid would leave a stolen session alive.
    this.#transaction(() => {
      this.#prepare("UPDATE admins SET pw_hash = ?, pw_salt = ? WHERE id = ?").run(hash, salt, id);
      this.revokeSessions();
      this.rotateSessionSecret();
      this.removeMcpToken();
    });
  }

  /** When the MCP token was made (ms), or null while the MCP server is off; an unreadable value counts as off. */
  mcpTokenCreatedAt(): number | null {
    return this.#mcpToken()?.createdAt ?? null;
  }

  /** Replaces any earlier token. Only its hash is kept, so the caller shows the token once. */
  createMcpToken(now = Date.now()): string {
    const token = newMcpToken();
    this.#setSetting("mcp_token", JSON.stringify({ hash: hashMcpToken(token), createdAt: now }));
    return token;
  }

  removeMcpToken(): void {
    this.#prepare("DELETE FROM settings WHERE key = 'mcp_token'").run();
  }

  checkMcpToken(given: string): boolean {
    const stored = this.#mcpToken();
    return stored !== null && digestsMatch(hashMcpToken(given), stored.hash);
  }

  /** Sessions issued before this time (ms) are void. Read on every check, since the reset script writes it. */
  sessionsValidAfter(): number {
    const value = Number(this.#setting("sessions_valid_after"));
    return Number.isFinite(value) && value > 0 ? value : 0;
  }

  revokeSessions(now = Date.now()): void {
    this.#setSetting("sessions_valid_after", String(now));
  }

  sessionSecret(): string {
    if (this.#secretOverride) return this.#secretOverride;
    const existing = this.#setting("session_secret");
    if (existing) return existing;
    return this.rotateSessionSecret();
  }

  /** A fixed override (shared across replicas) cannot be rotated from here. */
  rotateSessionSecret(): string {
    if (this.#secretOverride) return this.#secretOverride;
    const secret = randomBytes(32).toString("hex");
    this.#setSetting("session_secret", secret);
    return secret;
  }

  /** Names every site's host, so it never rotates: a new one would strand each site's data on its old host. */
  siteSecret(): string {
    if (this.#siteSecretOverride) return this.#siteSecretOverride;
    const existing = this.#setting("site_secret");
    if (existing) return existing;
    // Another process on the same database may have written one first; the stored value wins.
    this.#prepare("INSERT INTO settings (key, value) VALUES ('site_secret', ?) ON CONFLICT(key) DO NOTHING").run(
      randomBytes(32).toString("hex"),
    );
    return this.#setting("site_secret") as string;
  }

  /** A GIRICI_SITE_SECRET set after the database made its own moves every site to a new host. */
  siteSecretDiffers(): boolean {
    const stored = this.#setting("site_secret");
    return !!this.#siteSecretOverride && !!stored && stored !== this.#siteSecretOverride;
  }

  publicAccess(): boolean {
    return this.#setting("public_access") === "1";
  }

  setPublicAccess(on: boolean): void {
    this.#setSetting("public_access", on ? "1" : "0");
  }

  /** The admin's switch that seals page addresses in every visitor's browser. */
  sealAddresses(): boolean {
    return this.#setting("seal_addresses") === "1";
  }

  setSealAddresses(on: boolean): void {
    this.#setSetting("seal_addresses", on ? "1" : "0");
  }

  /** The notice shown before a proxied page reached by a shared link; on unless the admin turned it off. */
  deepLinkWarning(): boolean {
    return this.#setting("deep_link_warning") !== "0";
  }

  setDeepLinkWarning(on: boolean): void {
    this.#setSetting("deep_link_warning", on ? "1" : "0");
  }

  /** The proof-of-work browser check for visitors. */
  proofOfWork(): boolean {
    return this.#setting("proof_of_work") === "1";
  }

  setProofOfWork(on: boolean): void {
    this.#setSetting("proof_of_work", on ? "1" : "0");
  }

  /** Normalized host entries the admin blocked in Settings; an unreadable value counts as none. */
  blockedHosts(): string[] {
    const raw = this.#setting("blocked_hosts");
    if (!raw) return [];
    try {
      const parsed: unknown = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter((host): host is string => typeof host === "string") : [];
    } catch {
      return [];
    }
  }

  setBlockedHosts(hosts: readonly string[]): void {
    this.#setSetting("blocked_hosts", JSON.stringify(hosts));
  }

  brandName(): string | null {
    return this.#setting("brand_name");
  }

  setBrandName(name: string | null): void {
    if (name === null) this.#prepare("DELETE FROM settings WHERE key = 'brand_name'").run();
    else this.#setSetting("brand_name", name);
  }

  /** An unreadable value counts as no logo. */
  brandLogo(): { type: LogoType; sha256: string } | null {
    const raw = this.#setting("brand_logo");
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as { type?: unknown; sha256?: unknown };
      return typeof parsed.type === "string" && typeof parsed.sha256 === "string"
        ? { type: parsed.type as LogoType, sha256: parsed.sha256 }
        : null;
    } catch {
      return null;
    }
  }

  setBrandLogo(meta: { type: LogoType; sha256: string } | null): void {
    if (meta === null) this.#prepare("DELETE FROM settings WHERE key = 'brand_logo'").run();
    else this.#setSetting("brand_logo", JSON.stringify(meta));
  }

  #mcpToken(): { hash: string; createdAt: number } | null {
    const raw = this.#setting("mcp_token");
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as { hash?: unknown; createdAt?: unknown };
      return typeof parsed.hash === "string" && typeof parsed.createdAt === "number"
        ? { hash: parsed.hash, createdAt: parsed.createdAt }
        : null;
    } catch {
      return null;
    }
  }

  #prepare(sql: string): StatementSync {
    let statement = this.#statements.get(sql);
    if (!statement) {
      statement = this.#db.prepare(sql);
      this.#statements.set(sql, statement);
    }
    return statement;
  }

  #transaction(work: () => void): void {
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      work();
      this.#db.exec("COMMIT");
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }

  #adminRow(): AdminRow | null {
    const row = this.#prepare("SELECT * FROM admins ORDER BY id LIMIT 1").get() as AdminRow | undefined;
    return row ?? null;
  }

  #setting(key: string): string | null {
    const row = this.#prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | undefined;
    return row ? row.value : null;
  }

  #setSetting(key: string, value: string): void {
    this.#prepare(
      "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    ).run(key, value);
  }
}
