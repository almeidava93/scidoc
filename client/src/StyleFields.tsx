import { bodySizes, type DocumentFont, type DocumentStyle, documentFonts, houseStyle, papers, presetOf, stylePresets } from "../../shared/document-style.ts";

const fonts = Object.entries(documentFonts) as [DocumentFont, { label: string }][];
const spacings: [number, string][] = [[1, "Single"], [1.15, "1.15"], [1.5, "1.5"], [2, "Double"]];
const margins: [number, string][] = [[1.27, "1.27 cm (0.5 in)"], [2, "2 cm"], [2.5, "2.5 cm"], [2.54, "2.54 cm (1 in)"], [3, "3 cm"], [3.81, "3.81 cm (1.5 in)"]];
const colors = [
  ["headingColor", "Main headings"],
  ["subheadingColor", "Title and subheadings"],
  ["linkColor", "Links and citations"],
  ["tableHeaderColor", "Table header"],
] as const;

/** The usual choices, with the current value added when a project file set another. */
function choices(usual: [number, string][], value: number) {
  return usual.some(([option]) => option === value) ? usual : [...usual, [value, String(value)] as [number, string]].sort(([a], [b]) => a - b);
}

/** Fonts, sizes, page, and colours of the manuscript. Without a style, the fields show what exports use. */
export function StyleFields({ style, onChange, wordTemplate, latexTemplate }: {
  style?: DocumentStyle; onChange: (style: DocumentStyle | undefined) => void; wordTemplate: boolean; latexTemplate: boolean;
}) {
  const current = style ?? houseStyle;
  const change = (part: Partial<DocumentStyle>) => onChange({ ...current, ...part });
  const templates = [wordTemplate && "Word", latexTemplate && "LaTeX and PDF"].filter(Boolean).join(", ");
  return <fieldset className="style-fields">
    <legend>Document style</legend>
    <label>Style<select value={style ? presetOf(style)?.id ?? "custom" : "standard"} onChange={(event) =>
      onChange(stylePresets.find((preset) => preset.id === event.target.value)?.style)}>
      <option value="standard">SciDoc standard</option>
      {stylePresets.map((preset) => <option key={preset.id} value={preset.id}>{preset.name}</option>)}
      {style && !presetOf(style) && <option value="custom">Custom</option>}
    </select></label>
    <div className="style-grid">
      <label>Body font<select value={current.bodyFont} onChange={(event) => change({ bodyFont: event.target.value as DocumentFont })}>
        {fonts.map(([id, { label }]) => <option key={id} value={id}>{label}</option>)}
      </select></label>
      <label>Heading font<select value={current.headingFont} onChange={(event) => change({ headingFont: event.target.value as DocumentFont })}>
        {fonts.map(([id, { label }]) => <option key={id} value={id}>{label}</option>)}
      </select></label>
      <label>Text size<select value={current.fontSize} onChange={(event) => change({ fontSize: Number(event.target.value) as DocumentStyle["fontSize"] })}>
        {bodySizes.map((size) => <option key={size} value={size}>{size} pt</option>)}
      </select></label>
      <label>Line spacing<select value={current.lineSpacing} onChange={(event) => change({ lineSpacing: Number(event.target.value) })}>
        {choices(spacings, current.lineSpacing).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>
      <label>Paper<select value={current.paper} onChange={(event) => change({ paper: event.target.value as DocumentStyle["paper"] })}>
        {Object.entries(papers).map(([id, { label }]) => <option key={id} value={id}>{label}</option>)}
      </select></label>
      <label>Margins<select value={current.margin} onChange={(event) => change({ margin: Number(event.target.value) })}>
        {choices(margins, current.margin).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>
      {colors.map(([field, label]) => <label key={field}>{label}
        <input type="color" value={current[field]} onChange={(event) => change({ [field]: event.target.value })} /></label>)}
    </div>
    <p>{style ? "The editor shows this style now. Save the profile to keep it and use it in exports."
      : "Exports use these settings, and the editor keeps its standard look. Change one, or pick a style, to make the editor follow it too."}</p>
    {templates && <p>This profile has its own template for {templates}, which sets the look of those exports instead.</p>}
  </fieldset>;
}
