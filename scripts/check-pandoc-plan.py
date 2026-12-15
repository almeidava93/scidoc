"""Compare the executable's Cabal dependency graph to SciDoc's source lock."""
import json
import sys
from pathlib import Path


def check(plan_path, lock_path):
    plan = json.loads(plan_path.read_text(encoding="utf-8"))
    units = {unit["id"]: unit for unit in plan["install-plan"]}
    roots = [key for key, unit in units.items() if unit.get("component-name") == "exe:pandoc"]
    if len(roots) != 1:
        raise ValueError("Expected one pandoc executable in the Cabal plan")
    hashes = {}
    for line in lock_path.read_text().splitlines():
        digest, path, *_ = line.split()
        hashes[Path(path).name] = digest

    pending = roots.copy()
    visited = set()
    external = set()
    while pending:
        key = pending.pop()
        if key in visited:
            continue
        visited.add(key)
        unit = units[key]
        pending.extend(unit.get("depends", []))
        pending.extend(unit.get("exe-depends", []))
        package = f"{unit['pkg-name']}-{unit['pkg-version']}"
        if unit["type"] == "pre-existing":
            archive = f"{plan['compiler-id']}-src.tar.xz"
        elif unit.get("style") == "local":
            archive = f"pandoc-{units[roots[0]]['pkg-version']}.tar.gz"
        else:
            archive = package + ".tar.gz"
            if not unit.get("pkg-src-sha256") or hashes.get(archive) != unit["pkg-src-sha256"]:
                raise ValueError(f"Missing or mismatched source for {package}")
            external.add(package)
        if archive not in hashes:
            raise ValueError(f"Missing {archive} for {package}")
    if not external:
        raise ValueError("No external dependencies found")
    print(f"Verified {len(external)} external packages for {roots[0]}")


if __name__ == "__main__":
    check(Path(sys.argv[1]), Path("resources/sources.sha256"))
