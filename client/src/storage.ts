declare global {
  interface Window {
    sciDoc?: {
      preferences: Pick<Storage, "getItem" | "setItem" | "removeItem">;
    };
  }
}

export const storage = window.sciDoc?.preferences ?? window.localStorage;
