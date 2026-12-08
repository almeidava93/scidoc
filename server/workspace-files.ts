import { readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { citationStyleSchema } from "../shared/manuscript.ts";

const profileSchema = z.strictObject({
  wordReference: z.string().min(1).optional(),
  latexTemplate: z.string().min(1).optional(),
  citationStyle: citationStyleSchema.optional(),
  cslFile: z.string().min(1).optional(),
});

export async function profileFile(workspace: string, path: string, extensions: string[]) {
  const absolute = resolve(workspace, path);
  if (!extensions.some((extension) => absolute.toLowerCase().endsWith(extension))
      || !(await stat(absolute).catch(() => null))?.isFile()) {
    throw new Error(`Check export-profile.json. "${path}" must be an existing ${extensions.join(" or ")} file.`);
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

export async function loadExportProfile(workspace: string) {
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
