import { describe, expect, it } from "vitest";
import { createIsolatedBotGuardSession } from "../src/youtube/botguard-host.ts";

describe("createIsolatedBotGuardSession", () => {
  it("sends the worker's requests through the given fetch and reports a failed attestation", async () => {
    const urls: string[] = [];
    const session = createIsolatedBotGuardSession(async (input) => {
      urls.push(String(input));
      return new Response("<html>no challenge</html>", { status: 200 });
    });
    await expect(session).rejects.toThrow(/no botguard challenge/);
    expect(urls).toEqual(["https://www.youtube.com/"]);
  });

  it("passes a fetch failure back to the worker", async () => {
    const session = createIsolatedBotGuardSession(async () => {
      throw new Error("offline");
    });
    await expect(session).rejects.toThrow("offline");
  });

  it("stops a worker whose attestation never finishes", async () => {
    const session = createIsolatedBotGuardSession(() => new Promise<Response>(() => {}), { setupTimeoutMs: 200 });
    await expect(session).rejects.toThrow("botguard setup timed out");
  });

  it("leaves the server's own globals alone", async () => {
    await createIsolatedBotGuardSession(async () => new Response("")).catch(() => {});
    expect("window" in globalThis).toBe(false);
    expect("document" in globalThis).toBe(false);
  });
});
