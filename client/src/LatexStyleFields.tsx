import { zipSync } from "fflate";
import { useEffect, useRef, useState } from "react";
import type { ProfileSet } from "../../server/workspace-files.ts";
import { type FrontMatterKind, frontMatterKinds, type LatexStyleKit, type LatexStyleReport, type LatexStyleSettings } from "../../shared/latex-style.ts";
import { describeOption, sortOptions } from "./latex-options.ts";

type Settings = ProfileSet["profiles"][number]["settings"];
const splitOptions = (value: string) => value.split(",").map((option) => option.trim()).filter(Boolean);

async function answer<T>(response: Response): Promise<T> {
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error ?? "Could not read the style files.");
  return result;
}

/** Imports a journal's or conference's LaTeX style files, and shows whether exports match them. */
export function LatexStyleFields({ settings, imported, onChange, onImport, onBusy }: {
  settings: Settings;
  /** Files to import right away. */
  imported?: File[];
  onChange: (part: Partial<Settings>) => void;
  /** Takes an imported style, and the name its files suggest. */
  onImport: (part: Pick<Settings, "latexStyle" | "latexStyleSettings">, name: string) => void;
  /** Says when a style is being read or checked. */
  onBusy: (busy: boolean) => void;
}) {
  const { latexStyle: path, latexStyleSettings: current } = settings;
  const [kit, setKit] = useState<LatexStyleKit>();
  const [report, setReport] = useState<{ of: string; result: LatexStyleReport }>();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const checked = JSON.stringify([path, current, settings.citationStyle, settings.latexBibliographyStyle]);
  const result = report?.of === checked ? report.result : undefined;

  useEffect(() => onBusy(Boolean(busy)), [busy, onBusy]);

  const started = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the files are imported once, when the form opens with them.
  useEffect(() => {
    if (started.current || !imported?.length) return;
    started.current = true;
    void upload(imported);
  }, []);

  useEffect(() => {
    if (!path) return;
    let live = true;
    fetch(`/api/profiles/latex-style?${new URLSearchParams({ path })}`).then((response) => answer<LatexStyleKit>(response))
      .then((found) => { if (live) setKit(found); }).catch((reason) => { if (live) setError(reason.message); });
    return () => { live = false; };
  }, [path]);

  async function check(latexStyle: string, latexStyleSettings: LatexStyleSettings) {
    const { citationStyle, latexBibliographyStyle } = settings;
    setBusy("Checking the style. The first time can take a few minutes, while SciDoc downloads the LaTeX packages it needs…");
    setError("");
    try {
      const found = await answer<LatexStyleReport>(await fetch("/api/profiles/latex-style", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ latexStyle, latexStyleSettings, citationStyle, latexBibliographyStyle }) }));
      const measured = { ...latexStyleSettings, twoColumn: found.twoColumn };
      onChange({ latexStyle, latexStyleSettings: measured, style: found.style });
      setReport({ of: JSON.stringify([latexStyle, measured, citationStyle, latexBibliographyStyle]), result: found });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The style could not be checked.");
    } finally { setBusy(""); }
  }

  async function upload(files: File[]) {
    if (!files.length) return;
    setBusy("Reading the style files…");
    setError("");
    setReport(undefined);
    try {
      const zipped = files.length === 1 && /\.zip$/iu.test(files[0].name) ? files[0]
        : new Blob([zipSync(Object.fromEntries(await Promise.all(files.map(async (file) => [file.name, new Uint8Array(await file.arrayBuffer())] as const)))) as Uint8Array<ArrayBuffer>]);
      const found = await answer<{ path: string; kit: LatexStyleKit }>(await fetch("/api/profiles/file?field=latexStyle&name=style.zip", { method: "POST", body: zipped }));
      setKit(found.kit);
      const suggested = found.kit.styles[0].settings;
      onImport({ latexStyle: found.path, latexStyleSettings: suggested }, suggested.main.replace(/\.[^.]+$/u, "").replace(/[_-]+/gu, " "));
      await check(found.path, suggested);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not read the style files.");
      setBusy("");
    }
  }

  const change = (part: Partial<LatexStyleSettings>) => current && onChange({ latexStyleSettings: { ...current, ...part } });
  const found = kit?.styles.find((style) => style.settings.main === current?.main);
  const declared = found?.options ?? [];
  const finalCommand = found?.finalCommand;
  const oneOf = found?.oneOf ?? [];
  // A style saved without a choice that its files need gets the usual one.
  const missing = current ? oneOf.filter((group) => !group.some((option) => splitOptions(current.options).includes(option))).map(([usual]) => usual).join(",") : "";
  // biome-ignore lint/correctness/useExhaustiveDependencies: only what is missing matters.
  useEffect(() => { if (missing) change({ options: [...chosen, missing].join(",") }); }, [missing]);
  // Files that read no options stop LaTeX when given one.
  const stray = Boolean(found && !found.takesOptions && current?.options);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only what makes an option stray matters.
  useEffect(() => { if (stray) change({ options: "" }); }, [stray]);
  const chosen = splitOptions(current?.options ?? "");
  const single = declared.filter((option) => !oneOf.some((group) => group.includes(option)));
  const explained = sortOptions(single.filter((option) => describeOption(option)));
  const others = single.filter((option) => !describeOption(option));
  /** A checkbox, or a radio button for an option of a group, which replaces the group's other ones. */
  const choice = (option: string, group?: string[]) => {
    const about = describeOption(option);
    return <label key={option}><input type={group ? "radio" : "checkbox"} name={group && `style-choice-${group[0]}`} checked={chosen.includes(option)} disabled={Boolean(busy)} onChange={(event) =>
      change({ options: [...chosen.filter((each) => each !== option && !group?.includes(each)), ...(event.target.checked ? [option] : [])].join(",") })} />
      <span>{about && <>{about.label} </>}<code>{option}</code>{about?.description && <small>{about.description}</small>}</span></label>;
  };

  return <fieldset className="style-fields latex-style-fields">
    <legend>Journal or conference files</legend>
    <label>{path ? "Replace the LaTeX style files" : "LaTeX style files"}
      <input type="file" multiple accept=".zip,.sty,.cls,.bst" disabled={Boolean(busy)} onChange={(event) => {
        const files = [...event.target.files ?? []];
        event.target.value = "";
        void upload(files);
      }} /></label>
    {!path && <p>Optional. Choose the ZIP or the .sty, .cls, and .bst files from the journal or conference. PDF and LaTeX exports use them unchanged.</p>}
    {path && current && <>
      <p>Using <strong>{current.main}</strong></p>
      {declared.length || finalCommand ? <fieldset className="style-options">
        <legend>Which version of the paper?</legend>
        <p>These choices come from the journal’s own files. With none ticked, you get its standard version, which is often the one to submit. Tick only what the journal asks for.</p>
        {finalCommand && <label><input type="checkbox" checked={current.finalCommand === finalCommand} disabled={Boolean(busy)} onChange={(event) =>
          change({ finalCommand: event.target.checked ? finalCommand : undefined })} />
          <span>Final version <code>{`\\${finalCommand}`}</code><small>For an accepted paper. Usually shows the authors.</small></span></label>}
        {explained.map((option) => choice(option))}
        {oneOf.map((group) => <fieldset key={group[0]} className="style-options">
          <legend>{group.includes("main") ? "Which track?" : "Choose one"}</legend>
          <p>The files need one of these. If you are not sure, keep the first.</p>
          {group.map((option) => choice(option, group))}
        </fieldset>)}
        {others.length > 0 && <details open={others.some((option) => chosen.includes(option)) || undefined}>
          <summary>{explained.length ? "Other options" : "Options"} in these files ({others.length})</summary>
          <p>SciDoc doesn’t know what these do. The journal’s instructions should say when to use one.</p>
          {others.map((option) => choice(option))}
        </details>}
      </fieldset> : found && !found.takesOptions ? <p>These files have only one version, with nothing to choose.</p> : <label>Options for these files<input value={current.options} disabled={Boolean(busy)} placeholder="None" pattern="[A-Za-z0-9=.,_ \-]*"
        onChange={(event) => change({ options: event.target.value })} />
        <small>Leave this empty unless the journal’s instructions name options, such as “review”. Separate them with commas.</small></label>}
      <details className="style-more">
        <summary>If the title or style file is wrong</summary>
        {(kit?.styles.length ?? 0) > 1 && <label>Main style file<select value={current.main} disabled={Boolean(busy)} onChange={(event) => {
          const next = kit?.styles.find((style) => style.settings.main === event.target.value)?.settings;
          if (next) onChange({ latexStyleSettings: next });
        }}>{kit?.styles.map((style) => <option key={style.settings.main}>{style.settings.main}</option>)}</select></label>}
        <label>Title and author format<select value={current.frontMatter} disabled={Boolean(busy)} onChange={(event) => change({ frontMatter: event.target.value as FrontMatterKind })}>
          {Object.entries(frontMatterKinds).map(([kind, label]) => <option key={kind} value={kind}>{label}</option>)}
        </select><small>How the files expect the title, authors, and abstract. SciDoc picks this for you.</small></label>
      </details>
      <div className="style-actions">
        <button type="button" disabled={Boolean(busy)} onClick={() => void check(path, current)}>Check exports</button>
        <button type="button" disabled={Boolean(busy)} onClick={() => { setKit(undefined); setReport(undefined); setError(""); onChange({ latexStyle: undefined, latexStyleSettings: undefined, style: undefined }); }}>Stop using these files</button>
      </div>
    </>}
    <div role="status">
      {busy && <p>{busy}</p>}
      {!busy && result && (result.matches
        ? <p className="style-match"><strong>PDF and LaTeX match this style.</strong> SciDoc compared {result.compared} measurements of a sample paper with the style on its own, including margins, fonts, headings, and captions.</p>
        : <div className="style-mismatch"><strong>Exports differ from this style.</strong><ul>{result.problems.map((problem) => <li key={problem}>{problem}</li>)}</ul></div>)}
      {!busy && result && result.notes.map((note) => <p key={note}>{note}</p>)}
      {!busy && path && current && !result && !error && <p>Use <strong>Check exports</strong> to see whether PDF and LaTeX match the journal’s files.</p>}
    </div>
    {error && <p role="alert" className="workspace-error">{error}</p>}
  </fieldset>;
}
