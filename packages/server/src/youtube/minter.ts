import type { Logger } from "../log.ts";
import { proxyFailureLog } from "../upstream/proxy-failure.ts";
import type { FetchLike } from "./botguard-session.ts";
import { PoTokenMinter } from "./potoken.ts";

/** BotGuard starts on the first token request, so an instance that never plays YouTube never pays for it. */
export function createPoTokenMinter(fetchImpl: FetchLike, logger: Logger): PoTokenMinter {
  const onProxyFailure = proxyFailureLog(logger);
  return new PoTokenMinter(
    async () => {
      const { createIsolatedBotGuardSession } = await import("./botguard-host.ts");
      return createIsolatedBotGuardSession(fetchImpl);
    },
    Date.now,
    (error) => {
      logger.debug(`poToken minting failed: ${error instanceof Error ? error.message : String(error)}`);
      onProxyFailure(error);
    },
  );
}
