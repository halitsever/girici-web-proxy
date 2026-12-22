import { Worker } from "node:worker_threads";
import type { FetchLike } from "./botguard-session.ts";
import type { PoSession } from "./potoken.ts";

export type WorkerMessage =
  | { t: "fetch"; id: number; url: string; method: string; headers: Record<string, string>; body?: string }
  | { t: "ready"; expiresAt: number }
  | { t: "failed"; error: string }
  | { t: "minted"; id: number; token?: string; error?: string };

export type HostMessage =
  | { t: "fetched"; id: number; status?: number; body?: string; error?: string }
  | { t: "mint"; id: number; binding: string };

export interface IsolatedSessionOptions {
  /** How long attestation may take before the worker is stopped. */
  setupTimeoutMs?: number;
  /** How long one mint may take. */
  mintTimeoutMs?: number;
}

const WORKER_URL = new URL(
  import.meta.url.endsWith(".ts") ? "./botguard-worker.ts" : "./botguard-worker.js",
  import.meta.url,
);

/**
 * Runs BotGuard in a worker thread: the remote interpreter and the globals it needs stay out of the server's realm,
 * a challenge that hangs is cut off, and each refresh frees the old session's memory with its worker.
 */
export function createIsolatedBotGuardSession(
  fetchImpl: FetchLike,
  options: IsolatedSessionOptions = {},
): Promise<PoSession> {
  const setupTimeoutMs = options.setupTimeoutMs ?? 30_000;
  const mintTimeoutMs = options.mintTimeoutMs ?? 10_000;
  const worker = new Worker(WORKER_URL);
  // A session waiting for its next mint must not keep the process alive at shutdown.
  worker.unref();
  const mints = new Map<number, { resolve: (token: string) => void; reject: (error: Error) => void }>();
  let nextId = 0;
  let stopped = false;
  // A failure the worker reports as text keeps its cause chain here, so the upstream proxy log can still read it.
  let lastFetchError: Error | undefined;
  const post = (message: HostMessage) => {
    if (!stopped) worker.postMessage(message);
  };
  const stop = (reason: Error) => {
    if (stopped) return;
    stopped = true;
    void worker.terminate();
    for (const pending of mints.values()) pending.reject(reason);
    mints.clear();
  };

  return new Promise<PoSession>((resolve, reject) => {
    const timer = setTimeout(() => {
      const error = new Error("botguard setup timed out");
      stop(error);
      reject(error);
    }, setupTimeoutMs);
    worker.on("error", (cause: unknown) => {
      clearTimeout(timer);
      const error = cause instanceof Error ? cause : new Error(String(cause));
      stop(error);
      reject(error);
    });
    worker.on("exit", () => {
      clearTimeout(timer);
      const error = new Error("botguard worker exited");
      stop(error);
      reject(error);
    });
    worker.on("message", (message: WorkerMessage) => {
      switch (message.t) {
        case "fetch":
          fetchImpl(message.url, { method: message.method, headers: message.headers, body: message.body })
            .then(async (res) => post({ t: "fetched", id: message.id, status: res.status, body: await res.text() }))
            .catch((cause: unknown) => {
              const error = cause instanceof Error ? cause : new Error(String(cause));
              lastFetchError = error;
              post({ t: "fetched", id: message.id, error: error.message });
            });
          return;
        case "failed": {
          clearTimeout(timer);
          const error = lastFetchError?.message === message.error ? lastFetchError : new Error(message.error);
          stop(error);
          reject(error);
          return;
        }
        case "ready":
          clearTimeout(timer);
          resolve({
            expiresAt: message.expiresAt,
            mint: (binding) =>
              new Promise<string>((resolveMint, rejectMint) => {
                if (stopped) {
                  rejectMint(new Error("botguard session closed"));
                  return;
                }
                const id = nextId++;
                const cut = setTimeout(() => {
                  mints.delete(id);
                  rejectMint(new Error("botguard mint timed out"));
                }, mintTimeoutMs);
                mints.set(id, {
                  resolve: (token) => {
                    clearTimeout(cut);
                    resolveMint(token);
                  },
                  reject: (error) => {
                    clearTimeout(cut);
                    rejectMint(error);
                  },
                });
                post({ t: "mint", id, binding });
              }),
            close: () => stop(new Error("botguard session closed")),
          });
          return;
        case "minted": {
          const pending = mints.get(message.id);
          mints.delete(message.id);
          if (!pending) return;
          if (message.token !== undefined) pending.resolve(message.token);
          else pending.reject(new Error(message.error ?? "mint failed"));
          return;
        }
      }
    });
  });
}
