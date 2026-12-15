"""Build the companion source ZIP from verified upstream archives (Python 3.10+)."""
import tarfile
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
from time import sleep
from urllib.request import urlopen
from zipfile import ZipFile

LOCK = Path("resources/sources.sha256")
TEX = "https://ftp.math.utah.edu/pub/tex/historic/systems/texlive/2021/tlnet-final/archive/"
OUTPUT = Path("release/SciDoc-third-party-sources.zip")


def sources():
    for line in LOCK.read_text().splitlines():
        digest, path, *urls = line.split()
        group, name = path.split("/")
        if group == "tex":
            urls = [TEX + name]
        elif group in {"hs", "hs-extra"}:
            route = f"/package/{name.removesuffix('.tar.gz')}/{name}"
            urls = ["https://hackage-content.haskell.org" + route, "https://hackage.haskell.org" + route]
        if not urls or not all(url.startswith("https://") for url in urls):
            raise ValueError(f"Missing source URL for {path}")
        yield path, digest, urls


def download(item):
    path, digest, urls = item
    for attempt in range(3):
        try:
            with urlopen(urls[attempt % len(urls)], timeout=90) as response:
                data = response.read()
            break
        except OSError as error:
            if attempt == 2:
                raise RuntimeError(f"Unable to download {path}") from error
            sleep(2 ** attempt)
    if sha256(data).hexdigest() != digest:
        raise ValueError(f"Source checksum mismatch for {path}")
    return path, data


def check_tex(archive):
    """Match unmodified cache files to the included TeX Live packages by content."""
    expected = {}
    for line in Path("resources/tex-files.txt").read_text().splitlines():
        digest, package, name = line.split()
        if package in {"tlmgr", "updmap", "tectonic"}:
            continue
        original = package.removesuffix("+tectonic")
        expected.setdefault(original, {})[name] = None if original != package else digest
    for package, pending in expected.items():
        with archive.open(f"tex/{package}.tar.xz") as stream, tarfile.open(fileobj=stream, mode="r|xz") as source:
            for member in source:
                name = member.name.split("/")[-1]
                if name in pending and member.isfile():
                    digest = sha256(source.extractfile(member).read()).hexdigest()
                    if pending[name] in (None, digest):
                        del pending[name]
        if pending:
            raise ValueError(f"Unmatched TeX sources in {package}: {list(pending)}")


def package():
    entries = list(sources())
    names = {path for path, _, _ in entries}
    if len(names) != len(entries) or not all(any(p.startswith(group + "/") for p in names)
                                             for group in ("tex", "hs", "native")):
        raise ValueError("Duplicate or missing source groups")
    OUTPUT.parent.mkdir(exist_ok=True)
    with TemporaryDirectory(dir=OUTPUT.parent) as tmp:
        target = Path(tmp) / OUTPUT.name
        with ZipFile(target, "w") as archive, ThreadPoolExecutor(max_workers=6) as pool:
            for path, data in pool.map(download, entries):
                archive.writestr(path, data)
            archive.writestr("SHA256SUMS", "".join(f"{digest}  {path}\n" for path, digest, _ in entries))
            for file in [LOCK, "docs/distribution.md", "resources/tex-files.txt", "resources/third-party.txt",
                         "scripts/package-sources.py", "scripts/check-pandoc-plan.py", "scripts/stage-git.mjs", "scripts/portable-git.json",
                         "scripts/stage-desktop.ts", "scripts/install-tools.ts", "server/tools.ts",
                         "electron-builder.cjs", "package.json", "package-lock.json", "LICENSE"]:
                archive.write(file)
        with ZipFile(target) as archive:
            check_tex(archive)
            if archive.testzip() is not None:
                raise ValueError("Damaged source archive")
        target.replace(OUTPUT)
    print(f"Verified {len(entries)} upstream archives in {OUTPUT}")


if __name__ == "__main__":
    package()
