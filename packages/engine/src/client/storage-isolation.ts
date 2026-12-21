import {
  append,
  apply,
  assignOwn,
  createObject,
  define,
  defineData,
  indexOf,
  joined,
  now,
  ownValue,
  promiseThen,
  sliceOf,
  splitText,
  startsWith,
  toText,
} from "../shared/primordials.ts";
import { opfsFolder } from "../shared/partition.ts";
import { hookConstructor } from "./constructors.ts";
import { maskNative } from "./native-mask.ts";
import type { Realm, UrlContext } from "./url-context.ts";

const describe = Object.getOwnPropertyDescriptor;

/** Named storage and messaging share our origin, so each partition's databases, caches, channels and locks are prefixed. */
export function installStorageIsolation(win: Realm, ctx: UrlContext, partition: () => string): void {
  const strip = (name: string): string | null => {
    const prefix = partition();
    // Names of other partitions pass through here, and a third-party name tells which site embedded which.
    return startsWith(name, prefix) ? sliceOf(name, prefix.length) : null;
  };
  const page = pageRealm(win);

  prefixFirstArg(win.IDBFactory?.prototype, ["open", "deleteDatabase"], partition);
  wrap(
    win.IDBFactory?.prototype,
    "databases",
    (native) =>
      function (this: unknown) {
        return page.filter(
          () => apply(native, this, []),
          (all) => stripNamed(all as Named[], strip, page),
        );
      },
  );

  prefixFirstArg(win.CacheStorage?.prototype, ["open", "has", "delete"], partition);
  wrap(
    win.CacheStorage?.prototype,
    "keys",
    (native) =>
      function (this: unknown) {
        return page.filter(
          () => apply(native, this, []),
          (found) => {
            const all = found as string[];
            const own = page.list<string>();
            for (let index = 0; index < all.length; index++) {
              const name = strip(all[index] as string);
              if (name !== null) append(own, name);
            }
            return own;
          },
        );
      },
  );
  // match() with no cacheName searches every cache on the origin, so it is confined to this site's own caches.
  wrap(
    win.CacheStorage?.prototype,
    "match",
    (native) =>
      function (this: unknown, request: unknown, rawOptions?: unknown) {
        const caches = this as CacheStorage;
        const options = rawOptions as CacheQueryOptions & { cacheName?: string };
        if (options?.cacheName) {
          // Own fields on a null prototype: the native reads every option it knows of.
          const named = assignOwn(createObject<Record<string, unknown>>(null), options);
          defineData(named, "cacheName", partition() + options.cacheName);
          return apply(native, this, [request, named]);
        }
        return promiseThen(
          page.later(() => caches.keys()),
          (names) => {
            const next = (index: number): unknown => {
              if (index >= names.length) return undefined;
              const opened = page.later(() => caches.open(names[index] as string));
              const found = promiseThen(opened, (cache) =>
                page.later(() => cache.match(request as RequestInfo, options)),
              );
              return promiseThen(found, (hit) => (hit ? hit : next(index + 1)));
            };
            return next(0);
          },
        );
      },
  );

  const LockManager = (win as unknown as { LockManager?: { prototype: object } }).LockManager;
  prefixFirstArg(LockManager?.prototype, ["request"], partition);
  wrap(
    LockManager?.prototype,
    "query",
    (native) =>
      function (this: unknown) {
        return page.filter(
          () => apply(native, this, []),
          (found) => {
            const result = found as { held?: Named[]; pending?: Named[] };
            const out = assignOwn(page.object(), result);
            defineData(out, "held", stripNamed(result.held, strip, page));
            defineData(out, "pending", stripNamed(result.pending, strip, page));
            return out;
          },
        );
      },
  );

  if (win.BroadcastChannel) {
    win.BroadcastChannel = hookConstructor(win.BroadcastChannel, (input) =>
      joined([partition() + toText(input[0])], input, 1),
    );
  }

  installOpfs(win, partition);
  installCookieStore(win);
}

interface OpfsRealm {
  StorageManager?: { prototype: { getDirectory?: Method } };
  FileSystemHandle?: { prototype: object };
  FileSystemDirectoryHandle?: { prototype: { getDirectoryHandle?: Method } };
}

/**
 * The origin private file system root is one folder for our whole origin, so getDirectory hands each partition a
 * folder of its own. A handle has no parent, so nothing a page holds reaches the shared root.
 */
function installOpfs(win: Realm, partition: () => string): void {
  const realm = win as unknown as OpfsRealm;
  const manager = realm.StorageManager?.prototype;
  const getDirectory = manager?.getDirectory;
  const getDirectoryHandle = realm.FileSystemDirectoryHandle?.prototype.getDirectoryHandle;
  if (!manager || !getDirectory || !getDirectoryHandle) return;
  const page = pageRealm(win);
  manager.getDirectory = maskNative(function (this: unknown) {
    const folder = opfsFolder(partition());
    // A null prototype: the native reads `create` through the page's Object.prototype otherwise.
    const options = { __proto__: null, create: true };
    return page.filter(
      () => apply(getDirectory, this, []),
      (root) => apply(getDirectoryHandle, root, [folder, options]),
    );
  }, getDirectory);
  // A real root's name is empty, so the partition folder answers the same.
  const proto = realm.FileSystemHandle?.prototype;
  const descriptor = proto && describe(proto, "name");
  const getName = descriptor?.get;
  if (!proto || !descriptor || !getName) return;
  define(proto, "name", {
    ...descriptor,
    get: maskNative(function (this: unknown) {
      const name = apply(getName, this, []) as string;
      return name === opfsFolder(partition()) ? "" : name;
    }, getName),
  });
}

interface Named {
  name?: string;
}

/** Makes answers out of the window's own Promise, Object and Array, taken at install. */
interface PageRealm {
  /** run() as a promise of the window's realm, rejected if run throws. */
  later<T>(run: () => T | PromiseLike<T>): Promise<T>;
  /** The native promise run() returns, settled into what `take` makes of its answer; only `take` sees that answer. */
  filter<T, U>(run: () => unknown, take: (raw: T) => U): Promise<U>;
  object<T extends object>(): T;
  list<T>(): T[];
}

/**
 * In a window reused for another site, this realm's built-ins belong to the page that made the window, so promises,
 * arrays and objects handed to the page come from the window's own realm.
 */
function pageRealm(win: Realm): PageRealm {
  const PagePromise = win.Promise;
  const objectProto = win.Object.prototype;
  const PageArray = win.Array;
  const later = <T>(run: () => T | PromiseLike<T>) => new PagePromise<T>((resolve) => resolve(run()));
  return {
    __proto__: null,
    later,
    filter: <T, U>(run: () => unknown, take: (raw: T) => U): Promise<U> => {
      let raw: unknown;
      try {
        raw = run();
      } catch (error) {
        return new PagePromise<U>((_resolve, reject) => reject(error));
      }
      if (typeof raw !== "object" || raw === null) return later(() => take(raw as T));
      // An own constructor, so then() reads neither the page's Promise.prototype.constructor nor its then.
      defineData(raw, "constructor", PagePromise);
      return promiseThen(raw as Promise<T>, take);
    },
    object: <T extends object>() => createObject<T>(objectProto),
    list: <T>() => new PageArray<T>(),
  } as PageRealm;
}

/** Database and lock entries with this partition's prefix taken off, and other partitions' left out. */
function stripNamed(entries: Named[] | undefined, strip: (name: string) => string | null, page: PageRealm): Named[] {
  const out = page.list<Named>();
  if (!entries) return out;
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index] as Named;
    const name = entry.name === undefined ? undefined : strip(entry.name);
    if (entry.name !== undefined && name === null) continue;
    const copy = assignOwn(page.object<Named>(), entry);
    defineData(copy, "name", name ?? undefined);
    append(out, copy);
  }
  return out;
}

type Method = (this: unknown, ...args: unknown[]) => unknown;

/** Indexed, without spreads: adopting a frame runs this inside a page call, after the page may have replaced them. */
function prefixFirstArg(proto: object | undefined, methods: string[], prefix: () => string): void {
  for (let index = 0; index < methods.length; index++) {
    wrap(
      proto,
      methods[index] as string,
      (native) =>
        function (this: unknown, name: unknown, ...rest: unknown[]) {
          return apply(native, this, joined([prefix() + toText(name)], rest));
        },
    );
  }
}

/** Replaces a prototype method with a wrapper the caller builds from the original; `this` is left to the call site. */
function wrap(proto: object | undefined, name: string, make: (native: Method) => Method): void {
  if (!proto) return;
  const target = proto as Record<string, unknown>;
  const native = target[name];
  if (typeof native !== "function") return;
  target[name] = make(native as Method);
}

interface CookieItem {
  name: string;
  value: string;
}

/** cookieStore is a typed view of document.cookie, so it reuses the mirror the cookie hooks maintain. */
function installCookieStore(win: Realm): void {
  const instance = (win as unknown as { cookieStore?: Record<string, unknown> }).cookieStore;
  if (!instance) return;
  // WebKit gives the next document of a reused window a new cookieStore, which still inherits from this prototype.
  const CookieStore = (win as unknown as { CookieStore?: { prototype: Record<string, unknown> } }).CookieStore;
  const store = CookieStore?.prototype ?? instance;
  const page = pageRealm(win);
  const answer = page.later;
  const item = (name: string, value: string): CookieItem => {
    const made = page.object<CookieItem>();
    defineData(made, "name", name);
    defineData(made, "value", value);
    return made;
  };
  const parse = (text: string): CookieItem[] => {
    const pairs = splitText(text, "; ");
    const items = page.list<CookieItem>();
    for (let index = 0; index < pairs.length; index++) {
      const pair = pairs[index] as string;
      if (!pair) continue;
      const at = indexOf(pair, "=");
      // A pair without "=" is a cookie with an empty name, as browsers read it.
      append(items, at < 0 ? item("", pair) : item(sliceOf(pair, 0, at), sliceOf(pair, at + 1)));
    }
    return items;
  };
  // get/delete accept both a bare name and the { name } object form the native API allows.
  const nameOf = (input: unknown) =>
    typeof input === "object" && input ? toText((input as { name?: unknown }).name) : toText(input);
  store.get = (name: unknown) =>
    answer(() => {
      const items = parse(win.document.cookie);
      for (let index = 0; index < items.length; index++) {
        const found = items[index] as CookieItem;
        if (found.name === nameOf(name)) return found;
      }
      return null;
    });
  store.getAll = (name?: unknown) =>
    answer(() => {
      const items = parse(win.document.cookie);
      if (name === undefined || (typeof name === "object" && name && ownValue(name, "name") === undefined))
        return items;
      const wanted = nameOf(name);
      const matching = page.list<CookieItem>();
      for (let index = 0; index < items.length; index++) {
        const found = items[index] as CookieItem;
        if (found.name === wanted) append(matching, found);
      }
      return matching;
    });
  // The spec's defaults: path "/", the current host, a session cookie, and SameSite=Strict.
  store.set = (name: unknown, value?: unknown) =>
    answer(() => {
      const options = typeof name === "object" && name ? (name as Record<string, unknown>) : null;
      let line = options
        ? `${toText(ownValue(options, "name"))}=${toText(ownValue(options, "value"))}`
        : `${toText(name)}=${toText(value)}`;
      line += `; path=${options && typeof ownValue(options, "path") === "string" ? ownValue(options, "path") : "/"}`;
      if (options && typeof ownValue(options, "domain") === "string") line += `; domain=${ownValue(options, "domain")}`;
      if (options && typeof ownValue(options, "expires") === "number") {
        const seconds = ((ownValue(options, "expires") as number) - now()) / 1000;
        // Rounded up by hand: the page could have replaced Math.
        line += `; max-age=${seconds <= 0 ? 0 : seconds - (seconds % 1) + (seconds % 1 ? 1 : 0)}`;
      }
      const sameSite =
        options && typeof ownValue(options, "sameSite") === "string" ? ownValue(options, "sameSite") : "strict";
      line += `; samesite=${sameSite}`;
      if (options && ownValue(options, "partitioned") === true) line += "; partitioned";
      win.document.cookie = line;
    });
  store.delete = (name: unknown) =>
    answer(() => {
      const options = typeof name === "object" && name ? (name as Record<string, unknown>) : null;
      let line = `${nameOf(name)}=; max-age=0; path=${options && typeof ownValue(options, "path") === "string" ? ownValue(options, "path") : "/"}`;
      if (options && typeof ownValue(options, "domain") === "string") line += `; domain=${ownValue(options, "domain")}`;
      win.document.cookie = line;
    });
}
