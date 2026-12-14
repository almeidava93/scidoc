declare global {
  interface Window {
    sciDoc?: {
      checkUpdates(): Promise<void>;
      linkedName(): Promise<string | null>;
      openProject(queued: boolean): Promise<boolean>;
      writeFile(kind: string, id: string, data: Uint8Array): Promise<string | null>;
      onOpen(callback: () => void): () => void;
      preferences: Pick<Storage, "getItem" | "setItem" | "removeItem">;
    };
  }
}

export const storage = window.sciDoc?.preferences ?? window.localStorage;
