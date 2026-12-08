#!/usr/bin/env python3
"""Build the distributable zip straight from manifest.json.

The file list is derived from the manifest rather than hard-coded, so a file
added to content_scripts, icons or a ruleset is packaged automatically and can
never be forgotten. Entries get a fixed timestamp so the same source produces a
byte-identical zip.

Usage: python3 tools/build_zip.py [--out PATH]
"""

import argparse
import json
import os
import re
import sys
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_OUT = os.path.join(ROOT, "yt-ad-skipper.zip")
FIXED_TIME = (1980, 1, 1, 0, 0, 0)

# src="x" / href="x" in an HTML file. Only local, relative paths are followed:
# absolute URLs start with a scheme, "#" is an anchor, "//" is protocol-relative.
LOCAL_REF = re.compile(r"""(?:src|href)\s*=\s*["']([^"'>]+)["']""", re.IGNORECASE)


def local_refs(name):
    """Files an HTML/CSS/JS file loads, relative to the project root."""
    if not name.endswith((".html", ".css")):
        return set()
    with open(os.path.join(ROOT, name), encoding="utf-8") as fh:
        text = fh.read()
    refs = set()
    for raw in LOCAL_REF.findall(text):
        ref = raw.strip()
        if not ref or ref.startswith(("#", "//", "data:", "chrome-extension:")):
            continue
        if re.match(r"^[a-z][a-z0-9+.-]*:", ref, re.IGNORECASE):
            continue
        refs.add(os.path.normpath(os.path.join(os.path.dirname(name), ref)))
    return refs


def collect(manifest):
    # The manifest itself is the extension's entry point; it is read, not
    # listed, so it has to be added explicitly.
    files = {"manifest.json"}

    background = manifest.get("background") or {}
    if background.get("service_worker"):
        files.add(background["service_worker"])

    action = manifest.get("action") or {}
    if action.get("default_popup"):
        files.add(action["default_popup"])
    files.update((action.get("default_icon") or {}).values())

    for cs in manifest.get("content_scripts", []):
        files.update(cs.get("js", []))
        files.update(cs.get("css", []))

    files.update((manifest.get("icons") or {}).values())

    for res in (manifest.get("declarative_net_request") or {}).get("rule_resources", []):
        files.add(res["path"])

    # Follow what those files load themselves (popup.js and popup.css are only
    # linked from popup.html, never named in the manifest), to a fixed point.
    seen = set()
    queue = list(files)
    while queue:
        name = queue.pop()
        if name in seen:
            continue
        seen.add(name)
        for ref in local_refs(name):
            if ref not in files:
                files.add(ref)
                queue.append(ref)

    return sorted(files)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=DEFAULT_OUT)
    args = ap.parse_args()

    with open(os.path.join(ROOT, "manifest.json"), encoding="utf-8") as fh:
        manifest = json.load(fh)

    files = collect(manifest)

    missing = [f for f in files if not os.path.isfile(os.path.join(ROOT, f))]
    if missing:
        sys.exit(f"missing files referenced by manifest.json: {', '.join(missing)}")

    if os.path.exists(args.out):
        os.remove(args.out)

    with zipfile.ZipFile(args.out, "w", zipfile.ZIP_DEFLATED) as zf:
        for name in files:
            info = zipfile.ZipInfo(name, date_time=FIXED_TIME)
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o644 << 16
            with open(os.path.join(ROOT, name), "rb") as fh:
                zf.writestr(info, fh.read())

    size = os.path.getsize(args.out)
    print(f"{args.out}  v{manifest['version']}  {len(files)} files  {size} bytes")
    for name in files:
        print(f"  {name}")


if __name__ == "__main__":
    main()
