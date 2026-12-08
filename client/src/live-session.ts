import { HocuspocusProvider, WebSocketStatus } from "@hocuspocus/provider";
import { useEffect, useState } from "react";
import { Doc } from "yjs";
import { liveRoom } from "../../shared/live-draft.ts";

export type LiveSession = {
  document: Doc;
  generation: number;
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

    let active = true;
    let provider: HocuspocusProvider | undefined;
    let document: Doc | undefined;
    const address = new URL("/api/live", window.location.href);
    address.protocol = address.protocol === "https:" ? "wss:" : "ws:";
    fetch("/api/live-generation").then((response) => response.json()).then(({ generation }) => {
      if (!active) return;
      document = new Doc();
      const current = document;
      setSession({ document: current, generation, online: false, synced: false, pending: false, participants: 1, error: "" });
      function update(fields: Partial<LiveSession>) {
        setSession((session) => session?.document === current ? { ...session, ...fields } : session);
      }
      provider = new HocuspocusProvider({
        name: generation === 0 ? liveRoom : `${liveRoom}-${generation}`,
        url: address.href,
        document: current,
        onStatus: ({ status }) => update({ online: status === WebSocketStatus.Connected }),
        onSynced: ({ state }) => { if (state) update({ synced: true, error: "" }); },
        onUnsyncedChanges: ({ number }) => update({ pending: number > 0 }),
        onAwarenessChange: ({ states }) => update({ participants: states.filter((state) => state.scidoc === true).length }),
        onAuthenticationFailed: () => update({ error: "This live draft was replaced. Reload the page." }),
      });
      provider.setAwarenessField("scidoc", true);
    }).catch(() => { if (active) setSession(undefined); });
    return () => {
      active = false;
      provider?.destroy();
      document?.destroy();
    };
  }, [enabled]);

  return session;
}
