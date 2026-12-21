import { describe, expect, it } from "vitest";
import { hashPassword, PasswordBusyError, verifyPassword } from "../src/auth/password.ts";

describe("verifyPassword", () => {
  it("does not block the event loop while scrypt runs", async () => {
    const { hash, salt } = hashPassword("pw-123456");
    let ticked = false;
    setImmediate(() => (ticked = true));
    await verifyPassword("pw-123456", hash, salt);
    expect(ticked).toBe(true);
  });

  it("refuses new checks once the queue is full instead of piling them up", async () => {
    const { hash, salt } = hashPassword("pw-123456");
    const results = await Promise.allSettled(Array.from({ length: 60 }, () => verifyPassword("x", hash, salt)));
    const busy = results.filter((r) => r.status === "rejected" && r.reason instanceof PasswordBusyError);
    expect(busy.length).toBeGreaterThan(0);
    expect(results.some((r) => r.status === "fulfilled" && r.value === false)).toBe(true);
  });
});
