import { createContext, type ReactNode, useContext, useEffect, useState } from "react";

import { useStableCallback } from "../../hooks/useStableCallback";
import { Button } from "../ui/button";

interface ProxyAuthContextValue {
  readonly enabled: boolean;
  readonly logout: () => Promise<void>;
}

const ProxyAuthContext = createContext<ProxyAuthContextValue>({
  enabled: false,
  logout: async () => {},
});

export function useProxyAuth() {
  return useContext(ProxyAuthContext);
}

export function ProxyAuthGate({ children }: { readonly children: ReactNode }) {
  const bridge = window.desktopBridge;
  const [initial] = useState(() => {
    try {
      if (!bridge) return { enabled: false, error: null };
      if (typeof bridge.getProxyAuthEnabled !== "function") {
        throw new Error("Microsoft sign-in is unavailable. Restart the desktop app.");
      }
      return { enabled: bridge.getProxyAuthEnabled(), error: null };
    } catch (cause) {
      return {
        enabled: true,
        error: cause instanceof Error ? cause.message : "Could not check Microsoft sign-in.",
      };
    }
  });
  const enabled = initial.enabled;
  const [status, setStatus] = useState<{ enabled: boolean; signedIn: boolean } | null>(
    enabled ? null : { enabled: false, signedIn: false },
  );
  const [error, setError] = useState<string | null>(initial.error);
  const [waiting, setWaiting] = useState(false);

  const refresh = useStableCallback(async () => {
    if (!bridge || !enabled) return;
    try {
      setStatus(await bridge.getProxyAuthStatus());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not check sign-in.");
    }
  });

  // The Electron session can change when a browser callback or token refresh completes.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Subscribe to the desktop-owned session.
  useEffect(() => {
    if (!bridge || !enabled) return;
    const unsubscribe = bridge.onProxyAuthChanged((message) => {
      setWaiting(false);
      setError(message);
      void refresh();
    });
    void refresh();
    return unsubscribe;
  }, [bridge, enabled, refresh]);

  if (bridge && (!status || (status.enabled && !status.signedIn))) {
    const start = async () => {
      setError(null);
      try {
        await bridge.startProxyAuth();
        setWaiting(true);
      } catch (cause) {
        setWaiting(false);
        setError(cause instanceof Error ? cause.message : "Could not start Microsoft sign-in.");
      }
    };
    return (
      <main className="flex min-h-screen items-center justify-center bg-background p-6 text-foreground">
        <div className="w-full max-w-sm space-y-4">
          <h1 className="text-2xl font-semibold">Sign in to atQor AI Hub</h1>
          <p className="text-sm text-muted-foreground">
            Sign in with your Microsoft work account to use the AI proxy.
          </p>
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
          {status ? (
            <>
              <Button onClick={() => void start()}>
                {waiting ? "Open Microsoft sign-in again" : "Sign in with Microsoft"}
              </Button>
              {waiting ? (
                <p className="text-sm text-muted-foreground">
                  Complete sign-in in your browser, then return here.
                </p>
              ) : null}
            </>
          ) : (
            <Button variant="outline" onClick={() => void refresh()}>
              Retry
            </Button>
          )}
        </div>
      </main>
    );
  }

  return (
    <ProxyAuthContext
      value={{
        enabled: status?.enabled ?? false,
        logout: async () => {
          if (!bridge) return;
          try {
            await bridge.logoutProxyAuth();
          } catch (cause) {
            setError(cause instanceof Error ? cause.message : "Could not sign out.");
            throw cause;
          }
        },
      }}
    >
      {children}
    </ProxyAuthContext>
  );
}
