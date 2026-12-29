import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as DesktopProxyAuth from "../../app/DesktopProxyAuth.ts";
import * as DesktopIpc from "../DesktopIpc.ts";
import * as IpcChannels from "../channels.ts";

export const enabled = DesktopIpc.makeSyncIpcMethod({
  channel: IpcChannels.PROXY_AUTH_ENABLED_CHANNEL,
  result: Schema.Boolean,
  handler: Effect.fn("desktop.ipc.proxyAuth.enabled")(function* () {
    return (yield* DesktopProxyAuth.DesktopProxyAuth).enabled;
  }),
});

export const status = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.PROXY_AUTH_STATUS_CHANNEL,
  payload: Schema.Undefined,
  result: Schema.Struct({ enabled: Schema.Boolean, signedIn: Schema.Boolean }),
  handler: Effect.fn("desktop.ipc.proxyAuth.status")(function* () {
    const auth = yield* DesktopProxyAuth.DesktopProxyAuth;
    return { enabled: auth.enabled, signedIn: yield* auth.status };
  }),
});

export const start = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.PROXY_AUTH_START_CHANNEL,
  payload: Schema.Undefined,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.proxyAuth.start")(function* () {
    return yield* (yield* DesktopProxyAuth.DesktopProxyAuth).start;
  }),
});

export const logout = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.PROXY_AUTH_LOGOUT_CHANNEL,
  payload: Schema.Undefined,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.proxyAuth.logout")(function* () {
    return yield* (yield* DesktopProxyAuth.DesktopProxyAuth).logout;
  }),
});
