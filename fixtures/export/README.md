# Representative export manuscript

Both variants use fictional authors, references, and measurements. The reordered paper places the Results section before Methods, preserving content, targets, and citation keys.

| Target | Stable ID | Original | Reordered |
| --- | --- | --- | --- |
| Methods | `sec-methods` | Section 1 | Section 2 |
| Calibration | `sec-calibration` | Section 1.1 | Section 2.1 |
| Results | `sec-results` | Section 2 | Section 1 |
| Mean equation | `eq-mean` | Equation 1 | Equation 1 |
| Comparison figure | `fig-observations` | Figure 1 | Figure 1 |
| Summary table | `tbl-summary` | Table 1 | Table 1 |

Links marked `.cross-reference` identify the targets an exporter should resolve. Their descriptive text also makes the raw Markdown readable. The grouped citation contains two distinct works and a page range. With the included numeric style, Chen is first in the original and Silva is first in the reordered variant.

Run Pandoc from this directory so it can find the bibliography and figure. The first command uses Pandoc's default author–date style. The second uses the local numeric test style.

```powershell
pandoc manuscript.md --number-sections --citeproc --to=html --mathml
pandoc manuscript-reordered.md --number-sections --citeproc --csl=numeric.csl --to=html --mathml
```

The sample is input for the format-specific checks. Use both variants to verify heading numbering, links, citation ordering, captions, and assets in exported files.

## DOCX feasibility

Generated both variants with Pandoc 3.9.0.2, its default Word reference document, and the numeric test style. Opened both files in Microsoft Word and inspected both pages of each Word render.

| Feature | Observed in Word |
| --- | --- |
| Heading hierarchy | Methods and Results use Heading 1. Calibration uses Heading 2 and displays 1.1 in the original and 2.1 in the reordered export. The numbers are text in the heading paragraphs. Word does not recalculate them after a move. |
| Scientific content | The equation is a native Word equation. The embedded figure and editable table display with their captions. Captions contain descriptive text and have no sequence fields. |
| Internal links | All six links have matching Word bookmarks, including the equation, figure, and table. Links use descriptive text and carry no reference fields to recalculate a target number. |
| Citations | The reordered export swaps the Chen and Silva reference numbers and retains the 12–14 page range. Citations and bibliography entries are text. Word reports no document bibliography sources. |

For an editable submission with numbered headings or captions that recalculate in Word, the exporter needs native Word numbering and fields. Journals that require citations linked to Word's source manager also need native citation fields and a document bibliography. Both capabilities require work beyond the baseline Pandoc writer.

## LaTeX submission bundle

From this directory, generate the ZIP, extract it into a fresh directory, and compile from the extracted files with Tectonic.

```powershell
$check = Join-Path ([System.IO.Path]::GetTempPath()) ("scidoc-latex-" + [guid]::NewGuid())
New-Item -ItemType Directory -Path $check | Out-Null
python build_latex_bundle.py manuscript.md "$check/submission.zip"
Expand-Archive -LiteralPath "$check/submission.zip" -DestinationPath "$check/extracted"
Push-Location "$check/extracted"
try {
    tectonic --keep-logs --keep-intermediates main.tex
} finally {
    Pop-Location
}
```

The archive contains `main.tex`, `references.bib`, and `figures/calibration.png`. The source uses Pandoc's generic `article` template, numeric `natbib` citations, and the `unsrtnat` BibTeX style, which numbers citations by first appearance. Tectonic can fetch TeX packages on the first build. The archive keeps the manuscript inputs portable and assumes the recipient has a TeX toolchain.

Repeat with `manuscript-reordered.md` to check that cross-reference and citation commands calculate new numbers from the new document order. The six source labels stay the same.

Both ZIPs compiled with Tectonic 0.17.0 from fresh extraction directories. A second clean build using only cached TeX packages also succeeded. The compiler resolved all six labels and both citations. Calibration moved from 1.1 to 2.1, Chen and Silva swapped citation numbers, and Equation 1, Figure 1, and Table 1 retained their numbers.

## Submission PDF

Generate the PDF from the same ZIP you would send to a journal. Python runs the fixture script, Pandoc generates the ZIP, and Tectonic compiles it with its included BibTeX engine. Tectonic must be on PATH and may need network access to fetch its TeX packages on the first run.

```powershell
python -B build_submission_pdf.py "$check/submission.zip" "$check/submission.pdf"
```

Both manuscript versions produced two-page PDFs. All pages were inspected for layout, math, captions, and legibility. Each PDF has eight valid internal link destinations and embedded Latin Modern text and math fonts. Tectonic emitted a Fontconfig warning on this Windows installation, but the PDF inspection confirmed that the fonts were embedded and rendered correctly.

| Failure | Diagnostic |
| --- | --- |
| Tectonic unavailable | Reports that the executable was not found on PATH. |
| Figure or bibliography omitted | Names the missing archive member before compilation. |
| Invalid TeX | Returns a nonzero status and preserves Tectonic's file and line diagnostics in the console. |
| Undefined citation or cross-reference | Reports the unresolved target even if Tectonic produced a PDF. |

These failures leave any existing output PDF intact.
