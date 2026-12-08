import { HocuspocusProvider, WebSocketStatus } from "@hocuspocus/provider";
import { useEffect, useState } from "react";
import { Doc } from "yjs";
import { liveRoom } from "../../shared/live-draft.ts";

export type LiveSession = {
  document: Doc;
  online: boolean;
  synced: boolean;
  pending: boolean;
  participants: number;
  error: string;
};

export function useLiveSession(enabled: boolean) {
  const [session, setSession] = useState<LiveSession>();
  useEffect(() => {
    if (!enabled) return;

    const document = new Doc();
    const address = new URL("/api/live", window.location.href);
    address.protocol = address.protocol === "https:" ? "wss:" : "ws:";
    setSession({ document, online: false, synced: false, pending: false, participants: 1, error: "" });

    function update(fields: Partial<LiveSession>) {
      setSession((current) => current?.document === document ? { ...current, ...fields } : current);
    }

    const provider = new HocuspocusProvider({
      name: liveRoom,
      url: address.href,
      document,
      onStatus: ({ status }) => update({ online: status === WebSocketStatus.Connected }),
      onSynced: ({ state }) => { if (state) update({ synced: true, error: "" }); },
      onUnsyncedChanges: ({ number }) => update({ pending: number > 0 }),
      onAwarenessChange: ({ states }) => update({ participants: states.filter((state) => state.scidoc === true).length }),
      onAuthenticationFailed: () => update({ error: "Could not open the live draft. Restart SciDoc and reload this page." }),
    });
    provider.setAwarenessField("scidoc", true);
    return () => {
      provider.destroy();
      document.destroy();
    };
  }, [enabled]);

  return session;
}
