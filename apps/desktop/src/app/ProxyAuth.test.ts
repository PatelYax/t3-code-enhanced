// @effect-diagnostics nodeBuiltinImport:off - Verify the desktop's PKCE challenge.
import * as NodeCrypto from "node:crypto";
import { describe, expect, it, vi } from "vite-plus/test";

import { ProxyAuth, ProxyAuthRequestError, type ProxyAuthSession } from "./ProxyAuth.ts";

function setup() {
  let saved: ProxyAuthSession | null = null;
  let now = 1_000_000;
  const request = vi.fn(async (path: string, body: Record<string, string>): Promise<unknown> => {
    if (path === "/auth/start")
      return { authorization_url: "https://login.microsoftonline.com/tenant" };
    if (path === "/auth/exchange" || path === "/auth/refresh") {
      return {
        access_token: path === "/auth/exchange" ? "access-1" : "access-2",
        refresh_token: path === "/auth/exchange" ? "refresh-1" : "refresh-2",
        token_type: "Bearer",
        expires_in: 60,
        session_expires_at: 4_000,
      };
    }
    if (path === "/auth/logout" && body.refresh_token === "refresh-2") return null;
    throw new Error("Unexpected request");
  });
  const open = vi.fn(async () => {});
  const changed = vi.fn();
  const auth = new ProxyAuth({
    origin: "https://proxy.example.com",
    callbackScheme: "ai-hub",
    request,
    open,
    now: () => now,
    random: vi.fn().mockReturnValueOnce("v".repeat(43)).mockReturnValueOnce("s".repeat(43)),
    store: {
      load: async () => saved,
      save: async (session) => {
        saved = session;
      },
      clear: async () => {
        saved = null;
      },
    },
    changed,
  });
  return {
    auth,
    request,
    open,
    changed,
    setNow: (value: number) => (now = value),
    saved: () => saved,
  };
}

describe("desktop proxy sign-in", () => {
  it("binds browser sign-in to the pending state and exchanges its one-time code", async () => {
    const { auth, request, open, saved } = setup();
    await auth.start();
    expect(request).toHaveBeenCalledWith("/auth/start", {
      state: "s".repeat(43),
      challenge: NodeCrypto.createHash("sha256").update("v".repeat(43)).digest("base64url"),
    });
    expect(open).toHaveBeenCalledWith("https://login.microsoftonline.com/tenant");
    await expect(
      auth.callback(`ai-hub://proxy-auth/callback#state=wrong&code=code`),
    ).rejects.toThrow();
    await auth.callback(`ai-hub://proxy-auth/callback#state=${"s".repeat(43)}&code=code`);
    expect(request).toHaveBeenCalledWith("/auth/exchange", {
      code: "code",
      verifier: "v".repeat(43),
    });
    expect(saved()?.refreshToken).toBe("refresh-1");
    expect(await auth.access()).toBe("access-1");
    await expect(
      auth.callback(`ai-hub://proxy-auth/callback#state=${"s".repeat(43)}&code=code`),
    ).rejects.toThrow();
  });

  it("serializes concurrent refreshes and revokes the rotated session on sign-out", async () => {
    const { auth, request, setNow, saved } = setup();
    await auth.start();
    await auth.callback(`ai-hub://proxy-auth/callback#state=${"s".repeat(43)}&code=code`);
    setNow(1_055_000);
    expect(await Promise.all([auth.access(), auth.access()])).toEqual(["access-2", "access-2"]);
    expect(request.mock.calls.filter(([path]) => path === "/auth/refresh")).toHaveLength(1);
    await auth.logout();
    expect(request).toHaveBeenCalledWith("/auth/logout", { refresh_token: "refresh-2" });
    expect(saved()).toBeNull();
    await expect(auth.access()).rejects.toThrow();
  });

  it("returns to sign-in when the proxy rejects a refresh token", async () => {
    const { auth, request, setNow, saved } = setup();
    await auth.start();
    await auth.callback(`ai-hub://proxy-auth/callback#state=${"s".repeat(43)}&code=code`);
    setNow(1_055_000);
    request.mockRejectedValueOnce(new ProxyAuthRequestError(401));
    await expect(auth.access()).rejects.toThrow("HTTP 401");
    expect(saved()).toBeNull();
    expect(await auth.status()).toBe(false);
  });

  it("reports a rejected revocation after clearing the local session", async () => {
    const { auth, request, saved } = setup();
    await auth.start();
    await auth.callback(`ai-hub://proxy-auth/callback#state=${"s".repeat(43)}&code=code`);
    request.mockRejectedValueOnce(new ProxyAuthRequestError(401));
    await expect(auth.logout()).rejects.toThrow("could not revoke");
    expect(saved()).toBeNull();
  });
});
