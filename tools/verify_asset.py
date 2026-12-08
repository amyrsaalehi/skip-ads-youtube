#!/usr/bin/env python3
"""Verify a built extension zip the way a user experiences it.

Checks that the archive Chrome is handed actually has a manifest at its root and
every file that manifest references. Used by CI after publishing, and runnable
locally against any release asset.

Usage: python3 tools/verify_asset.py path/to/yt-ad-skipper.zip
"""

import json
import sys
import zipfile


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__.strip())

    path = sys.argv[1]
    with zipfile.ZipFile(path) as zf:
        names = set(zf.namelist())

        if "manifest.json" not in names:
            roots = sorted({n.split("/")[0] for n in names})
            sys.exit(
                "manifest.json is not at the zip root; Chrome will reject this.\n"
                f"top-level entries: {roots}"
            )

        manifest = json.loads(zf.read("manifest.json"))

        referenced = set()
        referenced.add(manifest.get("background", {}).get("service_worker", ""))
        action = manifest.get("action", {})
        referenced.add(action.get("default_popup", ""))
        referenced.update(action.get("default_icon", {}).values())
        referenced.update(manifest.get("icons", {}).values())
        for cs in manifest.get("content_scripts", []):
            referenced.update(cs.get("js", []))
            referenced.update(cs.get("css", []))
        for res in manifest.get("declarative_net_request", {}).get("rule_resources", []):
            referenced.add(res["path"])
        referenced.discard("")

        missing = sorted(referenced - names)
        if missing:
            sys.exit(f"manifest references files missing from the zip: {missing}")

    print(f"asset ok: v{manifest['version']}, {len(names)} files, manifest at root")


if __name__ == "__main__":
    main()
