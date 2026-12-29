// @effect-diagnostics nodeBuiltinImport:off globalFetch:off - Desktop owns the encrypted session and private token pipe.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeNet from "node:net";

import { parseBundledCodexProfile } from "@t3tools/shared/bundledCodex";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as ElectronSafeStorage from "../electron/ElectronSafeStorage.ts";
import * as ElectronShell from "../electron/ElectronShell.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as IpcChannels from "../ipc/channels.ts";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import { ProxyAuth, ProxyAuthRequestError, type ProxyAuthSession } from "./ProxyAuth.ts";

export class DesktopProxyAuthError extends Schema.TaggedError<DesktopProxyAuthError>()(
  "DesktopProxyAuthError",
  { message: Schema.String },
) {}

export class DesktopProxyAuth extends Context.Service<
  DesktopProxyAuth,
  {
    readonly enabled: boolean;
    readonly status: Effect.Effect<boolean, DesktopProxyAuthError>;
    readonly start: Effect.Effect<void, DesktopProxyAuthError>;
    readonly logout: Effect.Effect<void, DesktopProxyAuthError>;
    readonly callback: (url: string) => Effect.Effect<void, DesktopProxyAuthError>;
    readonly command: { readonly command: string; readonly args: readonly string[] } | null;
  }
>()("@ai-hub/desktop/app/DesktopProxyAuth") {}

const failure = (error: unknown) =>
  new DesktopProxyAuthError({
    message: error instanceof Error ? error.message : "Microsoft sign-in failed.",
  });

const decodeDocument = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown));

function decodeSession(value: unknown): ProxyAuthSession {
  if (typeof value !== "object" || value === null) throw new Error("Stored sign-in is invalid.");
  const session = value as Record<string, unknown>;
  if (
    typeof session.origin !== "string" ||
    typeof session.accessToken !== "string" ||
    !session.accessToken ||
    typeof session.refreshToken !== "string" ||
    !session.refreshToken ||
    typeof session.accessExpiresAt !== "number" ||
    !Number.isFinite(session.accessExpiresAt) ||
    typeof session.sessionExpiresAt !== "number" ||
    !Number.isFinite(session.sessionExpiresAt)
  ) {
    throw new Error("Stored sign-in is invalid.");
  }
  return {
    origin: session.origin,
    accessToken: session.accessToken,
    refreshToken: session.refreshToken,
    accessExpiresAt: session.accessExpiresAt,
    sessionExpiresAt: session.sessionExpiresAt,
  };
}

async function listen(auth: ProxyAuth, onDeliveryError: () => void) {
  const endpoint = `\\\\.\\pipe\\ai-hub-proxy-${NodeCrypto.randomUUID()}`;
  const key = NodeCrypto.randomBytes(32).toString("hex");
  const sockets = new Set<NodeNet.Socket>();
  const jobs = new Set<Promise<void>>();
  const server = NodeNet.createServer((socket) => {
    if (sockets.size >= 32) {
      socket.destroy();
      return;
    }
    sockets.add(socket);
    socket.setTimeout(80_000, () => socket.destroy());
    socket.on("error", () => {});
    socket.on("close", () => sockets.delete(socket));
    let frame = "";
    socket.on("data", (chunk: Buffer) => {
      frame += chunk.toString("utf8");
      if (Buffer.byteLength(frame) > 1024) return socket.destroy();
      const end = frame.indexOf("\n");
      if (end < 0) return;
      socket.removeAllListeners("data");
      let request: unknown;
      try {
        request = JSON.parse(frame.slice(0, end));
      } catch {
        socket.destroy();
        return;
      }
      if (
        end !== frame.length - 1 ||
        jobs.size >= 16 ||
        typeof request !== "object" ||
        request === null ||
        !("version" in request && request.version === 1) ||
        !("instanceId" in request && request.instanceId === "proxy") ||
        !("environmentId" in request && request.environmentId === "desktop") ||
        !("profileKey" in request && request.profileKey === key)
      ) {
        socket.destroy();
        return;
      }
      const job = auth.access().then(
        (token) => {
          socket.end(`${JSON.stringify({ token })}\n`);
        },
        () => {
          onDeliveryError();
          socket.destroy();
        },
      );
      jobs.add(job);
      void job.then(
        () => jobs.delete(job),
        () => {
          jobs.delete(job);
          onDeliveryError();
        },
      );
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(endpoint, () => {
      server.off("error", reject);
      resolve();
    });
  });
  server.on("error", () => {});
  return {
    endpoint,
    key,
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
      await Promise.all(jobs);
    },
  };
}

const make = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const fs = yield* FileSystem.FileSystem;
  const disabled = DesktopProxyAuth.of({
    enabled: false,
    status: Effect.succeed(false),
    start: Effect.fail(
      new DesktopProxyAuthError({ message: "Microsoft sign-in is not configured." }),
    ),
    logout: Effect.void,
    callback: Effect.fn("DesktopProxyAuth.disabledCallback")(() =>
      Effect.fail(new DesktopProxyAuthError({ message: "Microsoft sign-in is not configured." })),
    ),
    command: null,
  });
  if (!environment.isPackaged || environment.platform !== "win32") return disabled;
  const profilePath = environment.path.join(environment.resourcesPath, "tools", "azure.json");
  if (!(yield* fs.exists(profilePath))) return disabled;
  const contents = yield* fs.readFileString(profilePath);
  const document = yield* decodeDocument(contents);
  const profile = yield* Effect.try({
    try: () => parseBundledCodexProfile(document),
    catch: failure,
  });
  if (profile.auth !== "microsoft") return disabled;

  const shell = yield* ElectronShell.ElectronShell;
  const storage = yield* ElectronSafeStorage.ElectronSafeStorage;
  const windows = yield* ElectronWindow.ElectronWindow;
  const context = yield* Effect.context<
    | ElectronSafeStorage.ElectronSafeStorage
    | ElectronShell.ElectronShell
    | ElectronWindow.ElectronWindow
  >();
  const run = Effect.runPromiseWith(context);
  const file = environment.path.join(environment.stateDir, "proxy-session.enc");
  const origin = new URL(profile.endpoint).origin;
  const secure = async () => {
    if (!(await run(storage.isEncryptionAvailable))) {
      throw new Error("Secure storage is unavailable. Microsoft sign-in cannot be saved.");
    }
  };
  const auth = new ProxyAuth({
    origin,
    callbackScheme: "ai-hub",
    now: Date.now,
    random: () => NodeCrypto.randomBytes(32).toString("base64url"),
    request: async (path, body) => {
      const response = await fetch(new URL(path, origin), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        redirect: "error",
        signal: AbortSignal.timeout(20_000),
      });
      if (!response.ok) throw new ProxyAuthRequestError(response.status);
      return response.status === 204 ? null : response.json();
    },
    open: async (url) => {
      if (!(await run(shell.openExternal(url)))) {
        throw new Error("Could not open the Microsoft sign-in page.");
      }
    },
    store: {
      load: async () => {
        await secure();
        let contents: Buffer;
        try {
          contents = await NodeFSP.readFile(file);
        } catch (error) {
          if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
          throw error;
        }
        return decodeSession(JSON.parse(await run(storage.decryptString(contents))));
      },
      save: async (session) => {
        await secure();
        const encrypted = await run(storage.encryptString(JSON.stringify(session)));
        await NodeFSP.mkdir(environment.stateDir, { recursive: true });
        const temporary = `${file}.${NodeCrypto.randomUUID()}.tmp`;
        try {
          await NodeFSP.writeFile(temporary, encrypted, { mode: 0o600 });
          await NodeFSP.rename(temporary, file);
        } finally {
          await NodeFSP.rm(temporary, { force: true });
        }
      },
      clear: () => NodeFSP.rm(file, { force: true }),
    },
    changed: () => {
      void run(windows.sendAll(IpcChannels.PROXY_AUTH_CHANGED_CHANNEL));
    },
  });
  const broker = yield* Effect.acquireRelease(
    Effect.tryPromise({
      try: () =>
        listen(auth, () => {
          void run(Effect.logError("Could not deliver the proxy token to Codex."));
        }),
      catch: failure,
    }),
    (broker) => Effect.promise(broker.close),
  );
  const wrap = <T>(operation: () => Promise<T>) =>
    Effect.tryPromise({ try: operation, catch: failure });
  return DesktopProxyAuth.of({
    enabled: true,
    status: wrap(() => auth.status()),
    start: wrap(() => auth.start()),
    logout: wrap(() => auth.logout()),
    callback: Effect.fn("DesktopProxyAuth.callback")((url) => wrap(() => auth.callback(url))),
    command: {
      command: process.execPath,
      args: [
        environment.backendEntryPath,
        "__managed-chatgpt-token",
        broker.endpoint,
        "proxy",
        "desktop",
        broker.key,
      ],
    },
  });
});

export const layer = Layer.effect(DesktopProxyAuth, make);
