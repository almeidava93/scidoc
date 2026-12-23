import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { strFromU8, unzipSync } from "fflate";
import { newManuscript } from "../shared/manuscript.ts";
import { toolCommand } from "../server/tools.ts";

async function stop(server?: ChildProcess) {
  if (!server || server.exitCode !== null || server.signalCode !== null) return;
  const exited = once(server, "exit");
  server.kill();
  await exited;
}

test("submits a collaborative illustrated paper through versions, exports, and project import", async ({ browser, playwright }) => {
  test.skip(spawnSync(toolCommand("pandoc"), ["--version"]).status !== 0 || spawnSync(toolCommand("tectonic"), ["--version"]).status !== 0,
    "Requires Pandoc and Tectonic for the complete submission workflow.");
  test.setTimeout(180_000);
  const reservation = createServer().listen(0, "127.0.0.1");
  await once(reservation, "listening");
  const { port } = reservation.address() as AddressInfo;
  reservation.close();
  await once(reservation, "close");
  const address = `http://127.0.0.1:${port}`;
  const root = await mkdtemp(join(tmpdir(), "scidoc-release-test-"));
  const workspace = join(root, "workspace");
  const request = await playwright.request.newContext({ baseURL: address });
  const context = await browser.newContext();
  let server: ChildProcess | undefined;
  let logs = "";
  try {
    server = spawn(process.execPath, ["--import", "tsx", "server/dev.ts"], {
      env: { ...process.env, SCIDOC_PORT: String(port), SCIDOC_WORKSPACE: workspace },
      stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
    });
    server.stdout?.on("data", (data) => { logs += String(data); });
    server.stderr?.on("data", (data) => { logs += String(data); });
    await expect.poll(async () => {
      try { return (await request.get("/api/workspace", { timeout: 1000 })).status(); } catch { return 0; }
    }, { timeout: 15_000, message: logs }).toBe(200);

    const figure = await request.post("/api/figures", { data: await readFile("fixtures/export/figures/calibration.png") });
    expect(figure.status(), await figure.text()).toBe(201);
    const asset = (await figure.json()).asset as string;
    const csl = await request.post("/api/profiles/file?field=cslFile&name=numeric.csl", { data: await readFile("fixtures/export/numeric.csl") });
    expect(csl.status(), await csl.text()).toBe(201);
    const profiles = await request.get("/api/profiles");
    const profileSet = await profiles.json();
    profileSet.profiles.push({ id: "submission", name: "Submission", settings: { citationStyle: "vancouver" } }, { id: "journal", name: "Journal", settings: { cslFile: (await csl.json()).path } });
    profileSet.selected = "submission";
    expect((await request.put("/api/profiles", { headers: { "If-Match": profiles.headers().etag }, data: profileSet })).ok()).toBe(true);

    const snapshot = newManuscript();
    snapshot.metadata.title = "Calibration submission";
    snapshot.references = [{ id: "who2022", type: "report", title: "Equity within digital health technology within the WHO European Region: a scoping review",
      publisher: "WHO Regional Office for Europe", "publisher-place": "Copenhagen", number: "WHO/EURO:2022-6810-46576-67595",
      issued: { "date-parts": [[2022]] },
      URL: "https://iris.who.int/handle/10665/365326", license: "CC BY-NC-SA 3.0 IGO" }];
    snapshot.document = { type: "doc", content: [
      { type: "heading", attrs: { id: "sec-methods", level: 1 }, content: [{ type: "text", text: "Methods" }] },
      { type: "paragraph", content: [{ type: "text", text: "The report " }, { type: "citation", attrs: { items: [{ referenceId: "who2022" }] } },
        { type: "text", text: " informs the analysis. See " }, { type: "crossReference", attrs: { targetId: "fig-calibration" } }, { type: "text", text: "." }] },
      { type: "figure", attrs: { id: "fig-calibration", data: { asset, alt: "Two calibration series", caption: "Calibration readings" } } },
      { type: "table", attrs: { id: "tbl-values", caption: "Mean readings" }, content: [
        { type: "tableRow", content: [{ type: "tableHeader", content: [{ type: "paragraph", content: [{ type: "text", text: "Protocol" }] }] },
          { type: "tableHeader", content: [{ type: "paragraph", content: [{ type: "text", text: "Mean" }] }] }] },
        { type: "tableRow", content: [{ type: "tableCell", content: [{ type: "paragraph", content: [{ type: "text", text: "A" }] }] },
          { type: "tableCell", content: [{ type: "paragraph", content: [{ type: "text", text: "2.5" }] }] }] },
      ] },
    ] };
    const initial = await request.get("/api/manuscript");
    expect((await request.put("/api/manuscript", { headers: { "If-Match": initial.headers().etag }, data: snapshot })).ok()).toBe(true);

    const left = await context.newPage();
    const right = await context.newPage();
    await left.goto(`${address}/?live=1`);
    await right.goto(`${address}/?live=1`);
    await expect(left.getByRole("status")).toContainText("2 editors");
    await left.getByRole("textbox", { name: "Abstract", exact: true }).fill("Reviewed together for submission.");
    await expect(right.getByRole("textbox", { name: "Abstract", exact: true })).toHaveValue("Reviewed together for submission.");
    await left.getByRole("button", { name: "Save manuscript", exact: true }).click();
    await expect(left.getByText("All changes saved")).toBeVisible();
    await left.close();
    await right.close();

    const saved = await request.get("/api/manuscript");
    expect((await saved.json()).metadata.abstract).toBe("Reviewed together for submission.");
    const version = await request.post("/api/versions?name=Submission%20checkpoint", { headers: { "If-Match": saved.headers().etag } });
    expect(version.ok(), await version.text()).toBe(true);
    const id = (await version.json()).id as string;
    snapshot.metadata.title = "Changed after checkpoint";
    expect((await request.put("/api/manuscript", { headers: { "If-Match": saved.headers().etag }, data: snapshot })).ok()).toBe(true);
    const changed = await request.get("/api/manuscript");
    const restored = await request.post(`/api/versions?restore=${id}`, { headers: { "If-Match": changed.headers().etag } });
    expect(restored.ok(), await restored.text()).toBe(true);
    expect((await (await request.get("/api/manuscript")).json()).metadata.title).toBe("Calibration submission");

    const word = await request.post("/api/export?format=docx", { timeout: 125_000 });
    expect(word.ok(), await word.text()).toBe(true);
    const docx = unzipSync(await word.body());
    expect(strFromU8(docx["word/document.xml"])).toContain("SEQ Figure");
    expect(Object.keys(docx).some((name) => name.startsWith("word/media/"))).toBe(true);
    const latex = await request.post("/api/export?format=latex", { timeout: 125_000 });
    expect(latex.ok(), await latex.text()).toBe(true);
    expect(unzipSync(await latex.body())["figures/image-1.png"]).toBeDefined();
    const pdf = await request.post("/api/export?format=pdf", { timeout: 125_000 });
    expect(pdf.ok(), await pdf.text()).toBe(true);
    expect((await pdf.body()).subarray(0, 5).toString()).toBe("%PDF-");
    if (process.env.SCIDOC_REVIEW_OUTPUT) {
      await mkdir(process.env.SCIDOC_REVIEW_OUTPUT, { recursive: true });
      const outputs: [string, Buffer][] = [["submission.docx", await word.body()], ["submission-latex.zip", await latex.body()],
        ["submission.pdf", await pdf.body()]];
      await Promise.all(outputs.map(([name, bytes]) => writeFile(join(process.env.SCIDOC_REVIEW_OUTPUT ?? "", name), bytes)));
    }

    const project = await request.post("/api/project?save=1");
    expect(project.ok(), await project.text()).toBe(true);
    const archive = await project.body();
    const opened = await request.post("/api/project?open=1", { data: archive });
    expect(opened.ok(), await opened.text()).toBe(true);
    expect((await (await request.get("/api/manuscript")).json()).metadata.abstract).toBe("Reviewed together for submission.");
    expect((await (await request.get("/api/profiles")).json()).selected).toBe("submission");
    expect((await (await request.get("/api/versions")).json()).versions.length).toBeGreaterThan(0);
    expect((await request.get(`/api/figures?path=${encodeURIComponent(asset)}`)).ok()).toBe(true);
    expect((await request.post("/api/export?format=docx")).ok()).toBe(true);
  } finally {
    await context.close();
    await request.dispose();
    await stop(server);
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 });
  }
});
