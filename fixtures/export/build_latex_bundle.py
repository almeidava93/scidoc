"""Build a portable LaTeX ZIP for either manuscript fixture."""

import argparse
from pathlib import Path
import subprocess
from zipfile import ZIP_DEFLATED, ZipFile


FIXTURE_DIR = Path(__file__).resolve().parent
BUNDLE_ASSETS = ("references.bib", "figures/calibration.png")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manuscript", choices=["manuscript.md", "manuscript-reordered.md"])
    parser.add_argument("output", type=Path, help="Path to the output ZIP")
    args = parser.parse_args()

    source = subprocess.check_output(
        [
            "pandoc",
            args.manuscript,
            "--to=latex",
            "--standalone",
            "--number-sections",
            "--natbib",
            "--variable=documentclass:article",
            "--variable=biblio-style:unsrtnat",
            "--variable=natbiboptions:numbers",
            "--lua-filter=latex-cross-references.lua",
            "--fail-if-warnings",
        ],
        cwd=FIXTURE_DIR,
    )

    with ZipFile(args.output, "w", compression=ZIP_DEFLATED) as bundle:
        bundle.writestr("main.tex", source)
        for member in BUNDLE_ASSETS:
            bundle.write(FIXTURE_DIR / member, member)


if __name__ == "__main__":
    main()
