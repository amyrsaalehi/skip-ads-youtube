## Install

1. Download **`yt-ad-skipper.zip`** below and unzip it.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked**.
4. Select the folder that contains `manifest.json` — the folder you just
   unzipped into, **one level inside** where you extracted. If you cannot see
   `manifest.json` when you open the folder, you are one level too high.

> **"Manifest file is missing or unreadable"** means Chrome was handed the wrong
> directory: the `.zip` itself, or a folder above the one holding
> `manifest.json`. Selecting the correct folder fixes it; nothing is wrong with
> the download.

## What changed

See the commit history for this tag. The zip always matches the source at the
tag it is attached to.

## Notes

- Not on the Chrome Web Store, and it will not be. Ad blockers are rejected there.
- Server-side ad insertion cannot be skipped by any extension; see the README.
