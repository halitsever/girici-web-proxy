import { randomBytes, scrypt, scryptSync, timingSafeEqual } from "node:crypto";

const KEY_LENGTH = 64;
// scrypt runs on the libuv pool that DNS lookups share, so a login flood must not take every thread.
const MAX_RUNNING = 2;
const MAX_WAITING = 32;

/** Thrown when too many password checks are already queued; callers answer 429. */
export class PasswordBusyError extends Error {
  constructor() {
    super("too many password checks in flight");
  }
}

let running = 0;
const waiting: (() => void)[] = [];

async function slot<T>(work: () => Promise<T>): Promise<T> {
  if (running >= MAX_RUNNING) {
    if (waiting.length >= MAX_WAITING) throw new PasswordBusyError();
    await new Promise<void>((resolve) => waiting.push(resolve));
  }
  running++;
  try {
    return await work();
  } finally {
    running--;
    waiting.shift()?.();
  }
}

function derive(password: string, salt: string): Promise<Buffer> {
  return new Promise((resolve, reject) =>
    scrypt(password, salt, KEY_LENGTH, (err, key) => (err ? reject(err) : resolve(key))),
  );
}

/** Hash a password with a fresh random salt (scrypt). Only setup and password changes call it. */
export function hashPassword(password: string): { hash: string; salt: string } {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(password, salt, KEY_LENGTH).toString("hex");
  return { hash, salt };
}

/** Constant-time check of a password against a stored hash+salt, off the event loop and with bounded concurrency. */
export async function verifyPassword(password: string, hash: string, salt: string): Promise<boolean> {
  const expected = Buffer.from(hash, "hex");
  if (expected.length !== KEY_LENGTH) return false;
  const candidate = await slot(() => derive(password, salt));
  return timingSafeEqual(candidate, expected);
}
