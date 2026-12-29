// @effect-diagnostics nodeBuiltinImport:off - Exercise the private Windows token pipe.
import * as NodeFSP from "node:fs/promises";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { vi } from "vite-plus/test";

import * as ElectronSafeStorage from "../electron/ElectronSafeStorage.ts";
import * as ElectronShell from "../electron/ElectronShell.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import * as DesktopProxyAuth from "./DesktopProxyAuth.ts";

it.live("serves the signed-in proxy token through the private Codex command pipe", () =>
  Effect.gen(function* () {
    const root = yield* Effect.acquireRelease(
      Effect.promise(() => NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "ai-hub-proxy-test-"))),
      (directory) => Effect.promise(() => NodeFSP.rm(directory, { recursive: true, force: true })),
    );
    let state = "";
    yield* Effect.acquireRelease(
      Effect.sync(() =>
        vi.stubGlobal(
          "fetch",
          vi.fn(async (url: URL, init: RequestInit) => {
            const body = JSON.parse(String(init.body)) as Record<string, string>;
            if (url.pathname === "/auth/start") {
              state = body.state ?? "";
              return Response.json({
                authorization_url: "https://login.microsoftonline.com/tenant",
              });
            }
            if (url.pathname === "/auth/exchange") {
              return Response.json({
                access_token: "fixture-access",
                refresh_token: "fixture-refresh",
                token_type: "Bearer",
                expires_in: 3600,
                session_expires_at: 4_102_444_800,
              });
            }
            throw new Error("Unexpected request");
          }),
        ),
      ),
      () => Effect.sync(() => vi.unstubAllGlobals()),
    );
    const tools = NodePath.join(root, "resources", "tools");
    yield* Effect.promise(() => NodeFSP.mkdir(tools, { recursive: true }));
    yield* Effect.promise(() =>
      NodeFSP.writeFile(
        NodePath.join(tools, "azure.json"),
        JSON.stringify({
          provider: "openai",
          endpoint: "https://proxy.example.com/v1",
          deployment: "test",
          auth: "microsoft",
        }),
      ),
    );
    const environment = DesktopEnvironment.DesktopEnvironment.of({
      platform: "win32",
      isPackaged: true,
      resourcesPath: NodePath.join(root, "resources"),
      stateDir: NodePath.join(root, "state"),
      backendEntryPath: "server-entry",
      path: NodePath,
    } as unknown as DesktopEnvironment.DesktopEnvironment["Service"]);
    yield* Effect.gen(function* () {
      const auth = yield* DesktopProxyAuth.DesktopProxyAuth;
      assert.isTrue(auth.enabled);
      yield* auth.start;
      yield* auth.callback(`ai-hub://proxy-auth/callback#state=${state}&code=fixture-code`);
      assert.isTrue(yield* auth.status);
      const args = auth.command?.args;
      assert.isDefined(args);
      const result = yield* Effect.promise(
        () =>
          new Promise<string>((resolve, reject) => {
            const socket = NodeNet.createConnection(args![2]!);
            let data = "";
            socket.on("error", reject);
            socket.on("connect", () =>
              socket.write(
                `${JSON.stringify({
                  version: 1,
                  instanceId: args![3],
                  environmentId: args![4],
                  profileKey: args![5],
                })}\n`,
              ),
            );
            socket.on("data", (chunk: Buffer) => (data += chunk.toString()));
            socket.on("end", () => resolve(data));
          }),
      );
      assert.equal(JSON.parse(result).token, "fixture-access");
    }).pipe(
      Effect.provide(
        DesktopProxyAuth.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              NodeServices.layer,
              Layer.succeed(DesktopEnvironment.DesktopEnvironment, environment),
              Layer.succeed(ElectronSafeStorage.ElectronSafeStorage, {
                isEncryptionAvailable: Effect.succeed(true),
                encryptString: (value) => Effect.succeed(Buffer.from(value)),
                decryptString: (value) => Effect.succeed(Buffer.from(value).toString()),
                selectedStorageBackend: Effect.succeedNone,
              }),
              Layer.succeed(ElectronShell.ElectronShell, {
                openExternal: () => Effect.succeed(true),
                openSystemSettings: () => Effect.succeed(false),
                copyText: () => Effect.void,
              }),
              Layer.mock(ElectronWindow.ElectronWindow, { sendAll: () => Effect.void }),
            ),
          ),
        ),
      ),
    );
  }).pipe(Effect.scoped),
);
