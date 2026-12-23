import { readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { documentStyleSchema } from "../shared/document-style.ts";
import { latexStyleSettingsSchema } from "../shared/latex-style.ts";
import { citationStyleSchema } from "../shared/manuscript.ts";
import { defaultProfile, maxProfiles } from "../shared/profile.ts";

export const profileSchema = z.strictObject({
  wordReference: z.string().min(1).optional(),
  latexTemplate: z.string().min(1).optional(),
  citationStyle: citationStyleSchema.optional(),
  cslFile: z.string().min(1).optional(),
  latexCitations: z.enum(["biblatex", "natbib"]).optional(),
  latexBibliographyStyle: z.string().regex(/^[A-Za-z0-9_-]{1,60}$/u).optional(),
  /** How the manuscript looks, in the editor and in exports without a template of their own. */
  style: documentStyleSchema.optional(),
  /** The journal's own LaTeX style: a ZIP of its files, and how to load them. PDF and LaTeX exports use it. */
  latexStyle: z.string().min(1).optional(),
  latexStyleSettings: latexStyleSettingsSchema.optional(),
});

/** The profile settings that name a file, and the types each takes. */
export const profileFileTypes = { wordReference: [".docx"], latexTemplate: [".tex", ".latex"], cslFile: [".csl"], latexStyle: [".zip"] };
export const profileFileFields = ["wordReference", "latexTemplate", "cslFile", "latexStyle"] as const;

export const profileSetSchema = z.strictObject({
  selected: z.string().min(1),
  profiles: z.array(z.strictObject({
    id: z.string().regex(/^[a-z0-9-]{1,40}$/u),
    name: z.string().trim().min(1).max(80),
    settings: profileSchema,
    // One more than the panel allows, for a default that was changed before it was protected.
  })).min(1).max(maxProfiles + 1),
}).refine((value) => new Set(value.profiles.map((profile) => profile.id)).size === value.profiles.length
  && value.profiles.some((profile) => profile.id === value.selected));

export type ProfileSet = z.infer<typeof profileSetSchema>;

const hasSettings = (settings: object) => Object.values(settings).some((value) => value !== undefined);

/** Whether the set holds the default style as SciDoc defines it. */
export function keepsDefault({ profiles }: ProfileSet) {
  const found = profiles.find(({ id }) => id === defaultProfile.id);
  return found?.name === defaultProfile.name && !hasSettings(found.settings);
}

/** Puts the default style first. One that was changed, before it was protected, becomes a style of its own. */
function withDefault({ selected, profiles }: ProfileSet): ProfileSet {
  const old = profiles.find(({ id }) => id === defaultProfile.id);
  const others = profiles.filter((profile) => profile !== old);
  const standard = { ...defaultProfile, settings: {} };
  if (!old || !hasSettings(old.settings)) return { selected, profiles: [standard, ...others] };
  let id = "my-style";
  for (let next = 2; others.some((profile) => profile.id === id); next++) id = `my-style-${next}`;
  const name = old.name === "Default" || old.name === defaultProfile.name ? "My style" : old.name;
  return { selected: selected === defaultProfile.id ? id : selected, profiles: [standard, { ...old, id, name }, ...others] };
}

export async function profileFile(workspace: string, path: string, extensions: string[], insideWorkspace = false) {
  const absolute = resolve(workspace, path);
  const logical = relative(workspace, absolute);
  const local = await realpath(absolute).catch(() => null);
  const physical = local && relative(workspace, local);
  const outside = (value: string | null) => !value || isAbsolute(value) || value === ".." || value.startsWith(`..${sep}`);
  if ((insideWorkspace && (outside(logical) || outside(physical))) || !extensions.some((extension) => absolute.toLowerCase().endsWith(extension))
      || !(await stat(absolute).catch(() => null))?.isFile()) {
    throw new Error(`"${path}" must be an existing workspace ${extensions.join(" or ")} file.`);
  }
  return absolute;
}

export async function workspaceFigure(root: string, source: string) {
  const logical = relative(root, resolve(root, source));
  const local = isAbsolute(source) ? null : await realpath(resolve(root, source)).catch(() => null);
  const physical = local && relative(root, local);
  const outside = (path: string) => !path || isAbsolute(path) || path === ".." || path.startsWith(`..${sep}`);
  const info = local && await stat(local).catch(() => null);
  if (!local || !physical || outside(logical) || outside(physical) || !info || !info.isFile()) {
    throw new Error(`Put figure "${source}" inside the workspace and use its workspace-relative path.`);
  }
  return { local, logical: logical.split(sep).join("/"), size: info.size };
}

async function loadLegacyProfile(workspace: string) {
  const configuration = await readFile(join(workspace, "export-profile.json"), "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return "{}";
    throw error;
  });
  try {
    return profileSchema.parse(JSON.parse(configuration));
  } catch {
    throw new Error("Fix export-profile.json. Check its JSON syntax and the supported profile settings in the README.");
  }
}

export async function loadProfiles(workspace: string): Promise<ProfileSet> {
  const saved = await readFile(join(workspace, "profiles.json"), "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (saved === null) return withDefault({ selected: defaultProfile.id, profiles: [{ ...defaultProfile, settings: await loadLegacyProfile(workspace) }] });
  try { return withDefault(profileSetSchema.parse(JSON.parse(saved))); }
  catch { throw new Error("Fix profiles.json. Check the selected style and its settings."); }
}

export async function loadExportProfile(workspace: string) {
  const set = await loadProfiles(workspace);
  const selected = set.profiles.find((profile) => profile.id === set.selected);
  if (!selected) throw new Error("Select a style.");
  return selected.settings;
}
