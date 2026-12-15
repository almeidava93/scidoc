import { pathToFileURL } from "node:url";
import pkg from "../package.json" with { type: "json" };
import lock from "../package-lock.json" with { type: "json" };

export function releaseMode(event, ref, version, lockVersion, rootVersion) {
  if (event !== "push") return "test";
  if (ref !== `refs/tags/v${version}` || lockVersion !== version || rootVersion !== version) {
    throw new Error("Release tag, package.json and package-lock.json must agree");
  }
  const match = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(-beta\.[1-9]\d*)?$/.exec(version);
  if (!match) throw new Error("Expected vX.Y.Z or vX.Y.Z-beta.N with N >= 1");
  return match[1] ? "beta" : "stable";
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(releaseMode(process.env.GITHUB_EVENT_NAME, process.env.GITHUB_REF, pkg.version, lock.version, lock.packages[""].version));
}
