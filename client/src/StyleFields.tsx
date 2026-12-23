import { bodySizes, type DocumentFont, type DocumentStyle, documentFonts, type HeadingLook, type HeadingLooks, headingLooks, houseStyle, marginsOf, papers, presetOf, stylePresets } from "../../shared/document-style.ts";

const fonts = Object.entries(documentFonts) as [DocumentFont, { label: string }][];
const spacings: [number, string][] = [[1, "Single"], [1.15, "1.15"], [1.5, "1.5"], [2, "Double"]];
const marginSizes: [number, string][] = [[1.27, "1.27 cm (0.5 in)"], [2, "2 cm"], [2.5, "2.5 cm"], [2.54, "2.54 cm (1 in)"], [3, "3 cm"], [3.81, "3.81 cm (1.5 in)"]];
const sides = [["sides", "Side margins"], ["top", "Top margin"], ["bottom", "Bottom margin"]] as const;
const headingSizes = [9, 10, 11, 12, 13, 14, 16, 18, 20, 24].map((size): [number, string] => [size, `${size} pt`]);
const headingMarks = [["bold", "Bold"], ["italic", "Italic"], ["smallCaps", "Small caps"]] as const;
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
export function StyleFields({ style, onChange, wordTemplate, latexTemplate, latexStyle }: {
  style?: DocumentStyle; onChange: (style: DocumentStyle | undefined) => void; wordTemplate: boolean; latexTemplate: boolean; latexStyle: boolean;
}) {
  const current = style ?? houseStyle;
  const change = (part: Partial<DocumentStyle>) => onChange({ ...current, ...part });
  const margins = marginsOf(current);
  const headings = headingLooks(current);
  const changeHeading = (level: number, part: Partial<HeadingLook>) =>
    change({ headings: headings.map((look, index) => index === level ? { ...look, ...part } : look) as HeadingLooks });
  const templates = [wordTemplate && "Word", latexTemplate && "LaTeX and PDF"].filter(Boolean).join(", ");
  return <fieldset className="style-fields">
    <legend>Look</legend>
    <label>Start from a preset<select value={style ? presetOf(style)?.id ?? "custom" : "standard"} onChange={(event) =>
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
      {sides.map(([side, name]) => <label key={side}>{name}
        <select value={margins[side]} onChange={(event) => change({ margin: { ...margins, [side]: Number(event.target.value) } })}>
          {choices(marginSizes, margins[side]).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select></label>)}
      {colors.map(([field, label]) => <label key={field}>{label}
        <input type="color" value={current[field]} onChange={(event) => change({ [field]: event.target.value })} /></label>)}
    </div>
    <table className="style-headings">
      <caption>Headings</caption>
      <thead><tr><th scope="col">Level</th><th scope="col">Size</th>
        {headingMarks.map(([mark, name]) => <th key={mark} scope="col">{name}</th>)}<th scope="col">Position</th></tr></thead>
      <tbody>{headings.map((look, index) => {
        const level = `Level ${index + 1}`;
        return <tr key={level}>
          <th scope="row">{level}</th>
          <td><select aria-label={`${level} size`} value={look.size ?? ""} onChange={(event) =>
            changeHeading(index, { size: event.target.value ? Number(event.target.value) : undefined })}>
            <option value="">Auto</option>
            {(look.size ? choices(headingSizes, look.size) : headingSizes).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select></td>
          {headingMarks.map(([mark, name]) => <td key={mark}><input type="checkbox" aria-label={`${level} ${name.toLowerCase()}`}
            checked={look[mark]} onChange={(event) => changeHeading(index, { [mark]: event.target.checked })} /></td>)}
          <td><select aria-label={`${level} position`} value={look.align} onChange={(event) =>
            changeHeading(index, { align: event.target.value as HeadingLook["align"] })}>
            <option value="left">Left</option><option value="center">Center</option>
          </select></td>
        </tr>;
      })}</tbody>
    </table>
    {latexStyle && <p><strong>For the editor and Word only.</strong> These settings come close to the journal’s style. PDF and LaTeX use its files instead.</p>}
    {!style && <p>These are the default’s settings for exports, while the editor keeps its own standard look. Change one, or pick a preset, and the editor follows too.</p>}
    {templates && <p>This style has its own template for {templates}, which sets the look of those exports instead.</p>}
  </fieldset>;
}
