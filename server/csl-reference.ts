import { Cite } from "@citation-js/core";
import "@citation-js/plugin-csl";
import type { Reference } from "../shared/manuscript.ts";

export function cslReference(reference: Reference): Reference {
  const normalized = new Cite(reference).format("data", { format: "object" })[0] as Reference | undefined;
  if (!normalized || normalized.id !== reference.id) {
    throw new Error(`Could not prepare reference "${reference.id}" for export.`);
  }
  return normalized;
}
