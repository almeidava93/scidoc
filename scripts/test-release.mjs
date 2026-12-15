import assert from "node:assert/strict";
import { test } from "node:test";
import { releaseMode } from "./release-mode.mjs";

test("only a pushed stable tag enables signing", () => {
  const tag = "refs/tags/v1.2.3";
  for (const event of ["pull_request", "workflow_dispatch"]) {
    assert.equal(releaseMode(event, tag, "1.2.3", "1.2.3", "1.2.3"), "test");
  }
  assert.equal(releaseMode("push", tag, "1.2.3", "1.2.3", "1.2.3"), "stable");
  const beta = "0.3.0-beta.12";
  assert.equal(releaseMode("push", `refs/tags/v${beta}`, beta, beta, beta), "beta");
});

test("reject inconsistent versions and unsupported release names", () => {
  const tag = "refs/tags/v1.2.3";
  assert.throws(() => releaseMode("push", tag, "1.2.2", "1.2.2", "1.2.2"));
  assert.throws(() => releaseMode("push", tag, "1.2.3", "1.2.2", "1.2.3"));
  assert.throws(() => releaseMode("push", tag, "1.2.3", "1.2.3", "1.2.2"));
  for (const v of ["1.2", "01.2.3", "1.2.3-beta.0", "1.2.3-beta.01", "1.2.3-rc.1", "1.2.3-beta.1+dev"]) {
    assert.throws(() => releaseMode("push", `refs/tags/v${v}`, v, v, v));
  }
});
