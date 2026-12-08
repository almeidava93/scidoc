"""Compile a SciDoc fixture submission ZIP with Tectonic."""

import argparse
from pathlib import Path
import re
import shutil
import subprocess
from tempfile import TemporaryDirectory
from zipfile import BadZipFile, ZipFile

from build_latex_bundle import BUNDLE_ASSETS


def compile_bundle(archive: Path, output: Path) -> None:
    tectonic = shutil.which("tectonic")
    if tectonic is None:
        raise RuntimeError("Tectonic was not found on PATH. Install it before compiling a submission ZIP.")

    with TemporaryDirectory(dir=output.parent.resolve(), prefix="scidoc-pdf-") as staging:
        work = Path(staging)
        required_files = ("main.tex", *BUNDLE_ASSETS)
        with ZipFile(archive) as bundle:
            missing = sorted(set(required_files) - set(bundle.namelist()))
            if missing:
                raise RuntimeError("Submission ZIP is missing: " + ", ".join(missing))
            for member in required_files:
                bundle.extract(member, path=work)

        build = subprocess.run([tectonic, "--keep-logs", "main.tex"], cwd=work)
        if build.returncode:
            raise RuntimeError(f"Tectonic failed to compile main.tex (exit {build.returncode}). See its output above.")

        log = (work / "main.log").read_text(encoding="utf-8", errors="replace")
        unresolved = re.findall(
            r"^(?:LaTeX|Package natbib) Warning: (?:Citation|Reference)\b.*?undefined",
            log,
            flags=re.MULTILINE | re.DOTALL,
        )
        if unresolved:
            messages = "\n".join(" ".join(warning.split()) for warning in unresolved)
            raise RuntimeError(f"Unresolved citations or cross-references in main.tex:\n{messages}")

        pdf = work / "main.pdf"
        if not pdf.is_file():
            raise RuntimeError("Tectonic finished without producing main.pdf.")
        pdf.replace(output.absolute())


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path, help="LaTeX submission ZIP")
    parser.add_argument("output", type=Path, help="Path to the output PDF")
    args = parser.parse_args()
    if args.output.suffix.lower() != ".pdf":
        parser.error("the output path must end in .pdf")

    try:
        compile_bundle(args.archive, args.output)
    except (BadZipFile, OSError, RuntimeError) as error:
        parser.exit(1, f"PDF export failed: {error}\n")


if __name__ == "__main__":
    main()
