import type { ManuscriptSnapshot } from "../shared/manuscript.ts";
import { newManuscript } from "../shared/manuscript.ts";

/** The fictional manuscript in the documentation's screenshots. Its authors, data and references are invented. */

const text = (value: string, threadId?: string) => ({ type: "text", text: value, ...(threadId && { marks: [{ type: "comment", attrs: { threadId } }] }) });
const cite = (...ids: string[]) => ({ type: "citation", attrs: { items: ids.map((referenceId) => ({ referenceId })) } });
const refer = (targetId: string) => ({ type: "crossReference", attrs: { targetId } });
const math = (latex: string) => ({ type: "inlineMath", attrs: { latex } });
const heading = (id: string, level: number, value: string) => ({ type: "heading", attrs: { id, level }, content: [text(value)] });
const p = (...content: object[]) => ({ type: "paragraph", content });
const cell = (type: string, value: string) => ({ type, content: [p(text(value))] });
const row = (type: string, ...values: string[]) => ({ type: "tableRow", content: values.map((value) => cell(type, value)) });

const article = (id: string, family: string, given: string, title: string, year: number, volume: string, page: string) => ({
  id, type: "article-journal", title, author: [{ family, given }], issued: { "date-parts": [[year]] },
  "container-title": "Example Journal of Measurement", volume, page,
});

export const threads = [
  { threadId: "thread-demo-01", quote: "eight weeks", author: "Rafael Silva", body: "Do we say why eight weeks? A reviewer will ask." },
  { threadId: "thread-demo-02", quote: "largest at the inland site", author: "Mira Chen", body: "Add the confidence interval here too." },
];

export function demoManuscript(figure: string): ManuscriptSnapshot {
  const snapshot = newManuscript();
  snapshot.citationStyle = "vancouver";
  snapshot.metadata = {
    title: "Drift of low-cost soil sensors across three field sites",
    authors: [
      { name: "Mira Chen", degrees: "PhD", affiliations: ["Example Institute of Measurement"], corresponding: true, email: "mira.chen@example.org" },
      { name: "Rafael Silva", degrees: "MSc", affiliations: ["Department of Soil Science, Example University"] },
    ],
    abstract: "Low-cost sensors make dense soil monitoring affordable, but their readings drift. We compared 36 sensors with reference probes at three sites for eight weeks. Drift was largest at the inland site and fell by two thirds after a weekly field calibration.",
    language: "en-US",
  };
  snapshot.references = [
    article("chen2021", "Chen", "Mira", "Sampling strategies for bench calibration", 2021, "8", "21-30"),
    article("silva2023", "Silva", "Rafael", "Comparing repeated measurements across protocols", 2023, "10", "10-19"),
    article("okafor2022", "Okafor", "Ada", "Temperature effects on capacitive soil probes", 2022, "9", "44-58"),
    article("lindqvist2020", "Lindqvist", "Elsa", "A field guide to sensor drift", 2020, "7", "101-117"),
    article("moreau2024", "Moreau", "Jules", "Weekly recalibration of low-cost instruments", 2024, "11", "3-15"),
  ];
  snapshot.document = { type: "doc", content: [
    heading("sec-introduction", 1, "Introduction"),
    p(text("Low-cost sensors make dense soil monitoring affordable, yet their readings drift away from reference probes within weeks "), cite("lindqvist2020", "okafor2022"),
      text(". Bench calibration corrects the first readings but not what happens in the field "), cite("chen2021"), text(".")),
    heading("sec-methods", 1, "Methods"),
    heading("sec-sites", 2, "Sites and sensors"),
    p(text("We buried 36 capacitive sensors beside reference probes at three sites and logged both every hour for "), text("eight weeks", "thread-demo-01"),
      text(". Protocols followed earlier work "), cite("silva2023"), text(".")),
    heading("sec-drift", 2, "Estimating drift"),
    p(text("For each sensor, drift is the mean difference "), math("d_i = x_i - r_i"), text(" from its reference probe, summarised by site in "), refer("eq-drift"), text(".")),
    { type: "equation", attrs: { id: "eq-drift" }, content: [text("\\bar{d}_s = \\frac{1}{n_s} \\sum_{i=1}^{n_s} \\left( x_i - r_i \\right)")] },
    heading("sec-results", 1, "Results"),
    p(text("Drift was "), text("largest at the inland site", "thread-demo-02"), text(" and smallest on the coast ("), refer("fig-drift"), text("). Weekly calibration reduced it at every site, as "),
      refer("tbl-drift"), text(" shows, in line with recent findings "), cite("moreau2024"), text(".")),
    { type: "figure", attrs: { id: "fig-drift", data: { asset: figure, alt: "Line chart of mean drift over eight weeks at the coastal, valley and inland sites", caption: "Mean drift by site over eight weeks.", width: 75 } } },
    { type: "table", attrs: { id: "tbl-drift", caption: "Mean drift (% volumetric water content) before and after weekly calibration." }, content: [
      row("tableHeader", "Site", "Sensors", "Uncalibrated", "Calibrated"),
      row("tableCell", "Coastal", "12", "1.8", "0.6"),
      row("tableCell", "Valley", "12", "2.9", "1.0"),
      row("tableCell", "Inland", "12", "4.2", "1.4"),
    ] },
    heading("sec-discussion", 1, "Discussion"),
    p(text("The results were consistent across sites and suggest that calibration is worth doing every week.")),
  ] };
  return snapshot;
}

/** The demo's chart, drawn with SciDoc's own colours. */
export const chart = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 900 460" width="900" height="460" font-family="Segoe UI, Arial, sans-serif" font-size="20" fill="#4a4e57">
<rect width="900" height="460" fill="#fff"/>
<g stroke="#e8e9eb" stroke-width="1.5"><path d="M80 380H740M80 300H740M80 220H740M80 140H740M80 60H740"/></g>
<g text-anchor="end"><text x="68" y="387">0</text><text x="68" y="307">1</text><text x="68" y="227">2</text><text x="68" y="147">3</text><text x="68" y="67">4</text></g>
<g text-anchor="middle"><text x="80" y="412">1</text><text x="268" y="412">3</text><text x="457" y="412">5</text><text x="646" y="412">7</text><text x="740" y="412">8</text><text x="410" y="446">Week</text></g>
<g fill="none" stroke-width="4" stroke-linejoin="round" stroke-linecap="round">
<path stroke="#2340c4" d="M80 356 174 338 268 306 362 270 457 214 551 160 646 104 740 60"/>
<path stroke="#9b2468" d="M80 364 174 348 268 330 362 298 457 262 551 226 646 190 740 152"/>
<path stroke="#c78a00" d="M80 370 174 360 268 346 362 330 457 306 551 282 646 260 740 238"/></g>
<g font-weight="600"><text x="756" y="67" fill="#2340c4">Inland</text><text x="756" y="159" fill="#9b2468">Valley</text><text x="756" y="245" fill="#7a5200">Coastal</text></g>
</svg>`;
