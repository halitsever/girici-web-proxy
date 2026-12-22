import { parentPort } from "node:worker_threads";
import { createBotGuardSession, type FetchLike } from "./botguard-session.ts";
import type { HostMessage, WorkerMessage } from "./botguard-host.ts";

// BotGuard replaces window, document and navigator on its global object, so it runs here and not in the server.
const port = parentPort;
if (!port) throw new Error("botguard-worker must run as a worker thread");

const send = (message: WorkerMessage) => port.postMessage(message);
const waiting = new Map<number, { resolve: (res: Response) => void; reject: (error: Error) => void }>();
let nextId = 0;

/** Every request goes back to the server, whose fetch leaves through the relay's agent and egress IP. */
const relayFetch: FetchLike = (input, init = {}) =>
  new Promise((resolve, reject) => {
    const id = nextId++;
    waiting.set(id, { resolve, reject });
    send({
      t: "fetch",
      id,
      url: String(input),
      method: init.method ?? "GET",
      headers: Object.fromEntries(new Headers(init.headers).entries()),
      body: typeof init.body === "string" ? init.body : undefined,
    });
  });

const session = createBotGuardSession(relayFetch);

port.on("message", (message: HostMessage) => {
  if (message.t === "fetched") {
    const pending = waiting.get(message.id);
    waiting.delete(message.id);
    if (!pending) return;
    if (message.error !== undefined) pending.reject(new Error(message.error));
    else pending.resolve(new Response(message.body, { status: message.status }));
    return;
  }
  session
    .then((ready) => ready.mint(message.binding))
    .then(
      (token) => send({ t: "minted", id: message.id, token }),
      (error: unknown) => send({ t: "minted", id: message.id, error: errorText(error) }),
    );
});

session.then(
  (ready) => send({ t: "ready", expiresAt: ready.expiresAt }),
  (error: unknown) => send({ t: "failed", error: errorText(error) }),
);

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
