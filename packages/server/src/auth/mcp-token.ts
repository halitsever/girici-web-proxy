import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

/** The prefix lets secret scanners and people tell where a leaked token belongs. */
const PREFIX = "girici_mcp_";

/** 256 random bits, so a plain hash is enough to store it and guessing needs no rate limit. */
export function newMcpToken(): string {
  return PREFIX + randomBytes(32).toString("base64url");
}

export function hashMcpToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function digestsMatch(given: string, expected: string): boolean {
  const a = Buffer.from(given, "hex");
  const b = Buffer.from(expected, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}
