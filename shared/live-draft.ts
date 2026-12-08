import type { Doc } from "yjs";
import type { Reference } from "./manuscript.ts";

export const liveRoom = "manuscript";
export const liveBody = "body";

export function liveDraft(doc: Doc) {
  return {
    settings: doc.getMap<string>("settings"),
    references: doc.getMap<Reference>("references"),
  };
}
