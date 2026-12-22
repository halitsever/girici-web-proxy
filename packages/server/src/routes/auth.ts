import type { SiteDomain } from "@girici/engine/shared";
import express, { Router, type NextFunction, type Request, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import { clearSession, issueSession } from "../auth/cookie.ts";
import { addSiteSession, sessionAdmin } from "../auth/gate.ts";
import { generateSetupCode, setupCodeMatches } from "../auth/setup-code.ts";
import { PasswordBusyError } from "../auth/password.ts";
import type { AuthStore } from "../auth/store.ts";
import { clientKey } from "../http/client-ip.ts";
import { isOwnHost } from "../http/origin.ts";
import { limitByClient, rateLimiter, tokenBucket } from "../http/rate-limit.ts";

export interface AuthRouterOptions {
  loginMax?: number;
  statePerMinute?: number;
  /** The code the server printed at startup; without one, setup takes a code nobody has. */
  setupToken?: string;
  /** Subdomain mode: sign-in also issues the site session for every site host. */
  siteDomain?: SiteDomain;
}

interface Credentials {
  username: string;
  name: string;
  email: string;
  password: string;
}

const MIN_PASSWORD = 8;

/** Setup, login, logout and the state the SPA guard reads. State-changing routes are same-origin only. */
export function authRouter(store: AuthStore, options: AuthRouterOptions = {}): Router {
  // Exact paths only: the service worker guards these by name, so a variant such as /_g/Logout/ must miss too.
  const router = Router({ caseSensitive: true, strict: true });
  const json = express.json({ limit: "8kb" });
  const allowSetup = rateLimiter({ windowMs: 60_000, max: 5 });
  const setupCode = options.setupToken ?? generateSetupCode();
  // The UI reads the state on every load and navigation, so this sits well above what a person can click.
  const limitState = limitByClient(tokenBucket({ perMinute: options.statePerMinute ?? 300 }));

  router.get("/_g/auth/state", limitState, (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    // The UI reads this on every load, so an admin cookie from before subdomain mode gains its site session here.
    if (options.siteDomain) addSiteSession(req, res, store, options.siteDomain);
    res.json(state(store, isAuthed(store, req), options.siteDomain));
  });

  router.post("/_g/setup", json, (req, res) => {
    if (!guard(req, res, allowSetup)) return;
    if (store.hasAdmin()) {
      res.status(409).end();
      return;
    }
    // Whoever reaches a fresh instance first would otherwise own it; the code proves access to the server log.
    if (!setupCodeMatches((req.body as { setupToken?: unknown } | undefined)?.setupToken, setupCode)) {
      res.status(403).end();
      return;
    }
    const creds = readCredentials(req.body);
    if (!creds) {
      res.status(400).end();
      return;
    }
    const admin = store.createAdmin(creds);
    issueSession(req, res, admin.id, store.sessionSecret(), options.siteDomain);
    res.json(state(store, true, options.siteDomain));
  });

  // Ahead of the body parser, so a refused caller costs neither parsing nor scrypt. Keyed by /64 like the other limits.
  const loginRateLimit = rateLimit({
    windowMs: 60_000,
    limit: options.loginMax ?? 5,
    keyGenerator: (req) => clientKey(req.ip ?? "?"),
    standardHeaders: false,
    legacyHeaders: false,
    validate: false,
    handler: (_req, res) => res.status(429).end(),
  });
  const ownOrigin = (req: Request, res: Response, next: NextFunction) => {
    if (isOwnHost(req.get("origin"), req.get("host"))) next();
    else res.status(403).end();
  };
  router.post("/_g/login", ownOrigin, loginRateLimit, json, async (req, res) => {
    const body = req.body as { username?: unknown; password?: unknown };
    if (typeof body?.username !== "string" || typeof body?.password !== "string") {
      res.status(400).end();
      return;
    }
    let admin;
    try {
      admin = await store.verifyLogin(body.username, body.password);
    } catch (err) {
      if (!(err instanceof PasswordBusyError)) throw err;
      res.setHeader("Retry-After", "1");
      res.status(429).end();
      return;
    }
    if (!admin) {
      res.status(401).end();
      return;
    }
    issueSession(req, res, admin.id, store.sessionSecret(), options.siteDomain);
    res.json(state(store, true, options.siteDomain));
  });

  router.post("/_g/logout", ownOrigin, express.json({ limit: "1kb" }), (req, res) => {
    // Revoking needs a live session, so a stray request cannot sign the admin out of every device.
    const everywhere = (req.body as { everywhere?: unknown } | undefined)?.everywhere === true;
    if (everywhere && sessionAdmin(store, req.headers.cookie)) store.revokeSessions();
    clearSession(res, options.siteDomain);
    res.status(204).end();
  });

  return router;
}

interface AuthState {
  setup: boolean;
  authed: boolean;
  public: boolean;
  sealAddresses: boolean;
  /** The site domain's `value` in subdomain mode, so the UI knows which mode it runs in. */
  siteDomain: string | null;
  /** Effective: a private instance lets no visitor in, so it never warns. */
  deepLinkWarning: boolean;
  admin?: { username: string; name: string; email: string };
}

function isAuthed(store: AuthStore, req: Request): boolean {
  return sessionAdmin(store, req.headers.cookie) !== null;
}

function state(store: AuthStore, authed: boolean, siteDomain: SiteDomain | undefined): AuthState {
  const admin = store.admin();
  const isPublic = store.publicAccess();
  return {
    setup: admin === null,
    authed,
    public: isPublic,
    sealAddresses: store.sealAddresses(),
    siteDomain: siteDomain?.value ?? null,
    deepLinkWarning: isPublic && store.deepLinkWarning(),
    admin: authed && admin ? { username: admin.username, name: admin.name, email: admin.email } : undefined,
  };
}

/** Same-origin plus rate limit; writes the status and returns false when the request should stop. */
function guard(req: Request, res: Response, allow: (key: string) => boolean): boolean {
  if (!isOwnHost(req.get("origin"), req.get("host"))) {
    res.status(403).end();
    return false;
  }
  if (!allow(clientKey(req.ip ?? "?"))) {
    res.status(429).end();
    return false;
  }
  return true;
}

function readCredentials(body: unknown): Credentials | null {
  const value = body as Partial<Record<keyof Credentials, unknown>>;
  const username = str(value?.username);
  const name = str(value?.name);
  const email = str(value?.email);
  const password = typeof value?.password === "string" ? value.password : "";
  if (!username || !name || !email.includes("@") || password.length < MIN_PASSWORD) return null;
  return { username, name, email, password };
}

function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}
