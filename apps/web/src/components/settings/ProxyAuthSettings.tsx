import { useState } from "react";

import { useProxyAuth } from "../desktop/ProxyAuthGate";
import { Button } from "../ui/button";
import { SettingsRow, SettingsSection } from "./settingsLayout";

export function ProxyAuthSettings() {
  const auth = useProxyAuth();
  const [error, setError] = useState<string | null>(null);
  if (!auth.enabled) return null;

  return (
    <SettingsSection id="microsoft-sign-in" title="Microsoft account">
      <SettingsRow
        title="Microsoft sign-in"
        description={error ?? "Sign out of the AI proxy on this device."}
        control={
          <Button
            variant="outline"
            onClick={() => {
              setError(null);
              void auth
                .logout()
                .catch((cause: unknown) =>
                  setError(cause instanceof Error ? cause.message : "Could not sign out."),
                );
            }}
          >
            Sign out
          </Button>
        }
      />
    </SettingsSection>
  );
}
