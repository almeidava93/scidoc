import { join } from "node:path";

export function gitCommand() {
  const dir = process.env.SCIDOC_GIT_DIR;
  return dir ? join(dir, process.platform === "win32" ? "cmd/git.exe" : "bin/git") : "git";
}

export function gitEnvironment() {
  const dir = process.env.SCIDOC_GIT_DIR;
  if (!dir) return process.env;
  const base = process.platform === "win32" ? join(dir, "ucrt64") : dir;
  return {
    ...process.env, GIT_EXEC_PATH: join(base, "libexec", "git-core"),
    GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
    GIT_TEMPLATE_DIR: join(base, "share", "git-core", "templates"), GIT_TERMINAL_PROMPT: "0",
  };
}
