#!/usr/bin/env python3
"""Enforce pinned Python metadata and pip hash-checking requirements files.

This checker intentionally uses only the Python standard library. It does not
install project dependencies or execute package build hooks.
"""
from __future__ import annotations

import pathlib
import re
import sys
import tomllib

ROOT = pathlib.Path(__file__).resolve().parents[1]
ERRORS: list[str] = []
PIN = re.compile(r"^[A-Za-z0-9_.-]+==[A-Za-z0-9][A-Za-z0-9.!+_-]*(?:\s*;.*)?$")
HASH = re.compile(r"--hash=sha256:[0-9a-fA-F]{64}(?:\s|$)")


def fail(path: pathlib.Path, message: str) -> None:
    ERRORS.append(f"{path.relative_to(ROOT)}: {message}")


def check_pep508_pin(path: pathlib.Path, requirement: str, label: str) -> None:
    value = requirement.strip()
    if not PIN.fullmatch(value):
        fail(path, f"{label} must use an exact == version pin; found {value!r}")


def logical_lines(text: str):
    pending = ""
    for raw in text.splitlines():
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        if line.endswith("\\"):
            pending += line[:-1].rstrip() + " "
            continue
        yield pending + line
        pending = ""
    if pending:
        yield pending


def validate_pyproject(path: pathlib.Path) -> None:
    try:
        data = tomllib.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, tomllib.TOMLDecodeError) as exc:
        fail(path, f"cannot parse TOML ({type(exc).__name__})")
        return

    build_requires = data.get("build-system", {}).get("requires", [])
    project = data.get("project", {})
    requirements = list(build_requires)
    requirements.extend(project.get("dependencies", []))
    for group, values in project.get("optional-dependencies", {}).items():
        requirements.extend(values)
    for requirement in requirements:
        check_pep508_pin(path, requirement, "Python project/build dependency")


def validate_requirements(path: pathlib.Path) -> None:
    for number, line in enumerate(logical_lines(path.read_text(encoding="utf-8")), start=1):
        if line.startswith("-"):
            # Index/trusted-host directives are not package requirements.
            if line.startswith(("--index-url", "--extra-index-url", "--trusted-host")):
                continue
            fail(path, f"line {number}: editable, URL, VCS, or other pip options are not allowed in the locked requirements file")
            continue
        requirement = line.split(" --hash=", 1)[0].strip()
        if not PIN.fullmatch(requirement):
            fail(path, f"line {number}: requirement must use an exact == version pin")
        hashes = re.findall(r"--hash=sha256:([0-9a-fA-F]+)", line)
        if not hashes or any(len(value) != 64 for value in hashes):
            fail(path, f"line {number}: requirement must include at least one 64-character SHA-256 hash")


def main() -> int:
    pyprojects = sorted(ROOT.rglob("pyproject.toml"))
    for path in pyprojects:
        if any(part in {".git", ".venv", "venv", "node_modules"} for part in path.parts):
            continue
        validate_pyproject(path)

    manifests = sorted(ROOT.rglob("requirements*.txt"))
    for path in manifests:
        if any(part in {".git", ".venv", "venv", "node_modules"} for part in path.parts):
            continue
        try:
            validate_requirements(path)
        except (OSError, UnicodeError) as exc:
            fail(path, f"cannot read requirements file ({type(exc).__name__})")

    if ERRORS:
        print("Python dependency policy FAILED:")
        for error in ERRORS:
            print(f" - {error}")
        print("\nDo not install unresolved dependencies. Pin compatible versions, generate hashes")
        print("from a trusted package source, and install lockfiles with pip --require-hashes.")
        return 1

    if not manifests:
        print("No requirements*.txt lockfile found; no third-party Python install is authorized by this check.")
    print(f"Python dependency policy passed: {len(pyprojects)} pyproject file(s), {len(manifests)} hashed requirements file(s).")
    return 0


if __name__ == "__main__":
    sys.exit(main())
