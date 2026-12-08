"""Verify the portable LaTeX source produced for both manuscripts."""

import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from zipfile import ZipFile

FIXTURES = Path(__file__).resolve().parent
TARGETS = {
    "sec-methods", "sec-calibration", "sec-results",
    "eq-mean", "fig-observations", "tbl-summary",
}


class LatexBundleTest(unittest.TestCase):
    def test_both_bundles_keep_relative_assets_and_native_references(self):
        variants = (
            ("manuscript.md", ["Methods", "Results"]),
            ("manuscript-reordered.md", ["Results", "Methods"]),
        )
        with tempfile.TemporaryDirectory() as work:
            for variant, headings in variants:
                with self.subTest(variant=variant):
                    output = Path(work) / (Path(variant).stem + ".zip")
                    subprocess.run(
                        [sys.executable, FIXTURES / "build_latex_bundle.py", variant, output],
                        cwd=work,
                        check=True,
                    )
                    with ZipFile(output) as archive:
                        self.assertCountEqual(
                            archive.namelist(),
                            ["main.tex", "references.bib", "figures/calibration.png"],
                        )
                        self.assertIsNone(archive.testzip())
                        source = archive.read("main.tex").decode("utf-8")

                    self.assertEqual(re.findall(r"\\section\{(Methods|Results)\}", source), headings)
                    self.assertEqual(set(re.findall(r"\\label\{([^}]+)\}", source)), TARGETS)
                    self.assertEqual(set(re.findall(r"\\ref\{([^}]+)\}", source)), TARGETS)
                    self.assertIn(r"\citet{chen2021}", source)
                    self.assertIn(r"\citealp[pp.~12--14]{silva2023}", source)
                    self.assertIn(r"\bibliography{references.bib}", source)
                    self.assertRegex(source, r"\\includegraphics\[[^]]+\]\{figures/calibration\.png\}")
