// @effect-diagnostics nodeBuiltinImport:off - Browser sign-in uses a local PKCE verifier.
import * as NodeCrypto from "node:crypto";

export interface ProxyAuthSession {
  readonly origin: string;
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly accessExpiresAt: number;
  readonly sessionExpiresAt: number;
}

export class ProxyAuthRequestError extends Error {
  readonly status: number;
  constructor(status: number) {
    super(`Proxy authentication failed (HTTP ${status}).`);
    this.status = status;
  }
}

interface ProxyAuthOptions {
  readonly origin: string;
  readonly callbackScheme: string;
  readonly request: (path: string, body: Record<string, string>) => Promise<unknown>;
  readonly open: (url: string) => Promise<void>;
  readonly now: () => number;
  readonly random: () => string;
  readonly store: {
    readonly load: () => Promise<ProxyAuthSession | null>;
    readonly save: (session: ProxyAuthSession) => Promise<void>;
    readonly clear: () => Promise<void>;
  };
  readonly changed: () => void;
}

export class ProxyAuth {
  private readonly options: ProxyAuthOptions;
  private pending: { readonly state: string; readonly verifier: string } | null = null;
  private session: ProxyAuthSession | null | undefined;
  private queue: Promise<void> = Promise.resolve();

  constructor(options: ProxyAuthOptions) {
    this.options = options;
  }

  private exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation);
    this.queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private async load(): Promise<ProxyAuthSession | null> {
    if (this.session === undefined) {
      const session = await this.options.store.load();
      this.session = session?.origin === this.options.origin ? session : null;
    }
    if (this.session && this.session.sessionExpiresAt <= this.options.now()) {
      await this.options.store.clear();
      this.session = null;
      this.options.changed();
    }
    return this.session;
  }

  private async accept(value: unknown): Promise<ProxyAuthSession> {
    if (typeof value !== "object" || value === null) throw new Error("Invalid sign-in response.");
    const response = value as Record<string, unknown>;
    if (
      typeof response.access_token !== "string" ||
      !response.access_token ||
      typeof response.refresh_token !== "string" ||
      !response.refresh_token ||
      response.token_type !== "Bearer" ||
      typeof response.expires_in !== "number" ||
      !Number.isFinite(response.expires_in) ||
      response.expires_in <= 0 ||
      typeof response.session_expires_at !== "number" ||
      !Number.isFinite(response.session_expires_at) ||
      response.session_expires_at * 1000 <= this.options.now()
    ) {
      throw new Error("Invalid sign-in response.");
    }
    const session: ProxyAuthSession = {
      origin: this.options.origin,
      accessToken: response.access_token,
      refreshToken: response.refresh_token,
      accessExpiresAt: Math.min(
        this.options.now() + response.expires_in * 1000,
        response.session_expires_at * 1000,
      ),
      sessionExpiresAt: response.session_expires_at * 1000,
    };
    await this.options.store.save(session);
    this.session = session;
    this.options.changed();
    return session;
  }

  status(): Promise<boolean> {
    return this.exclusive(async () => (await this.load()) !== null);
  }

  start(): Promise<void> {
    return this.exclusive(async () => {
      const verifier = this.options.random();
      const state = this.options.random();
      const challenge = NodeCrypto.createHash("sha256")
        .update(verifier, "ascii")
        .digest("base64url");
      const result = await this.options.request("/auth/start", { challenge, state });
      if (
        typeof result !== "object" ||
        result === null ||
        !("authorization_url" in result) ||
        typeof result.authorization_url !== "string"
      ) {
        throw new Error("Invalid sign-in response.");
      }
      const url = new URL(result.authorization_url);
      if (
        url.protocol !== "https:" ||
        url.hostname !== "login.microsoftonline.com" ||
        url.username ||
        url.password ||
        url.port
      ) {
        throw new Error("The proxy returned an invalid Microsoft sign-in URL.");
      }
      this.pending = { state, verifier };
      try {
        await this.options.open(url.href);
      } catch (error) {
        this.pending = null;
        throw error;
      }
    });
  }

  callback(value: string): Promise<void> {
    return this.exclusive(async () => {
      if (value.length > 16_384) throw new Error("Invalid sign-in callback.");
      const url = new URL(value);
      const fragment = new URLSearchParams(url.hash.slice(1));
      const state = fragment.get("state");
      const code = fragment.get("code");
      const expected = this.pending;
      if (
        url.protocol !== `${this.options.callbackScheme}:` ||
        url.host !== "proxy-auth" ||
        url.username ||
        url.password ||
        url.pathname !== "/callback" ||
        url.search ||
        fragment.size !== 2 ||
        !state ||
        !/^[A-Za-z0-9_-]{43}$/.test(state) ||
        !code ||
        !expected ||
        state.length !== expected.state.length ||
        !NodeCrypto.timingSafeEqual(Buffer.from(state), Buffer.from(expected.state))
      ) {
        throw new Error("Invalid or expired sign-in callback. Please try again.");
      }
      this.pending = null;
      const response = await this.options.request("/auth/exchange", {
        code,
        verifier: expected.verifier,
      });
      await this.accept(response);
    });
  }

  access(): Promise<string> {
    return this.exclusive(async () => {
      const session = await this.load();
      if (!session) throw new Error("Sign in with Microsoft to use the proxy.");
      if (session.accessExpiresAt > this.options.now() + 10_000) return session.accessToken;
      let response: unknown;
      try {
        response = await this.options.request("/auth/refresh", {
          refresh_token: session.refreshToken,
        });
      } catch (error) {
        if (error instanceof ProxyAuthRequestError && error.status === 401) {
          await this.options.store.clear();
          this.session = null;
          this.options.changed();
        }
        throw error;
      }
      return (await this.accept(response)).accessToken;
    });
  }

  logout(): Promise<void> {
    return this.exclusive(async () => {
      const session = await this.load();
      let revokeRejected = false;
      if (session) {
        try {
          await this.options.request("/auth/logout", { refresh_token: session.refreshToken });
        } catch (error) {
          if (!(error instanceof ProxyAuthRequestError) || error.status !== 401) throw error;
          revokeRejected = true;
        }
      }
      await this.options.store.clear();
      this.session = null;
      this.pending = null;
      this.options.changed();
      if (revokeRejected) {
        throw new Error("Signed out locally, but the proxy could not revoke the session.");
      }
    });
  }
}
