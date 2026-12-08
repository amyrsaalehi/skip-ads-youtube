# YouTube Ad Skipper v2

A Chrome (Manifest V3) extension with two independent layers:

1. **Network blocking** — `declarativeNetRequest` rules stop ad requests before
   anything renders, so most ads never exist to skip.
2. **DOM skipper** — the v1 engine still runs and handles anything that slips
   through: it clicks *Skip Ad*, and for unskippable ads it mutes, speeds up and
   seeks to the end, then restores your volume and playback speed.

Each layer has its own toggle. If network blocking ever causes trouble, turn it
off and you keep exactly the v1 behaviour.

## Install

### From a release (recommended)

1. Open **[Releases](../../releases/latest)** and download `yt-ad-skipper.zip`.
2. Unzip it somewhere permanent — Chrome reads the folder on every launch, so
   do not unpack to `/tmp` or to Downloads if you clean that out.
3. Open `chrome://extensions` and enable **Developer mode**.
4. **Load unpacked** → select the unzipped folder (the one with `manifest.json`).
5. Open YouTube. Nothing else to do.

> **“Manifest file is missing or unreadable”** means Chrome was handed the wrong
> directory. Unzipping almost always creates a folder, so the path is one level
> deeper than where you extracted: open the folder and confirm you can see
> `manifest.json` in it, then select *that* folder. Selecting its parent, or the
> `.zip` itself, produces exactly this error.
>
> Pick the **release asset** (`yt-ad-skipper.zip` under Releases), not the green
> **Code → Download ZIP** button. The source archive unpacks to
> `skip-ads-youtube-<version>/` and also contains `.github/`, `tests/` and
> `tools/`, none of which belong in a loaded extension.

Chrome refuses to install a `.crx` from outside the Web Store on Windows and
macOS, which is why this ships as a zip to load unpacked rather than as an
installer. It is not on the Web Store, and it will not be: ad blockers are
rejected there.

### From source

```bash
git clone https://github.com/amyrsaalehi/skip-ads-youtube
cd skip-ads-youtube
node tests/run.js && node tests/validate.js
```

Then load the repo folder unpacked, same as above.

Chromium browsers work: Chrome, Edge, Brave, Vivaldi, Opera.

## Settings

| Setting | Default | Layer | Effect |
| --- | --- | --- | --- |
| Enabled | on | both | Master switch |
| Skip skippable ads | on | DOM | Clicks “Skip Ad” the moment it is visible |
| Fast-forward unskippable | on | DOM | Mute + 16× + seek to the ad's end |
| Mute during ads | on | DOM | Restores your previous mute state afterwards |
| Hide feed ads | on | CSS | Feed, sidebar, masthead and overlay ad slots |
| Block ad requests | on | network | Blocks ad hosts/endpoints outright |
| Strict mode | off | network | Also blocks midroll negotiation and ad markers on `videoplayback` |

Settings sync through `chrome.storage.sync` and apply to open tabs immediately.
The background worker owns the rulesets; the popup only writes settings.

## Why "no ads at all" cannot be guaranteed

- **Server-side ad insertion (SSAI).** YouTube can splice the ad into the same
  `videoplayback` stream as the video. There is no separate request to block and
  no seekable boundary. Blocking that stream blocks the video too. Strict mode
  makes an attempt by matching `ad_type` / `oad` parameters, which is why it is
  off by default and why it can break playback.
- **Anti-adblock enforcement.** YouTube can detect blocked ad requests and show
  the "ad blockers violate the Terms of Service" wall. If that happens, turn off
  *Block ad requests* — the DOM layer keeps working without it.
- **You are in an arms race.** Rule filters and DOM selectors both go stale when
  YouTube ships changes. Both are grouped in one place each: `rules_core.json`
  and `SKIP_SELECTORS` in `content.js`.

## How it works

```
manifest.json            MV3 manifest, two rule_resources, one service worker
background.js            enables/disables rulesets to match the popup settings
rules_core.json          ad hosts + ad endpoints. Never touches playback requests
rules_strict.json        get_midroll_info, ad_type, oad. Playback-risky, opt-in
content.js               DOM skip engine (v1)
content.css              feed/masthead hiding, gated on html.ytad-hide-feed
popup.html/.css/.js      settings UI
icons/                   16/32/48/128 px
tools/gen_icons.py       regenerates icons: python3 -I tools/gen_icons.py
tests/run.js             DOM behaviour harness: node tests/run.js
tests/validate.js        manifest + DNR ruleset validation: node tests/validate.js
```

Design notes worth knowing:

- Only the background context can call `updateEnabledRulesets`, so the popup
  cannot put the extension into a state the worker disagrees with.
- `rules_core.json` carries a test that fails the build if any core rule starts
  matching `googlevideo` / `videoplayback` — playback breakage is treated as a
  regression, not a tuning choice.
- No rule may match `main_frame`; the validator enforces it.
- The DOM engine acts on the same tick it detects the ad, not the next one.
- Static ad end-cards (logo + countdown + Skip) sometimes render with no known
  class and after the player has dropped `ad-showing`, so a visible "Skip"
  control inside an ad-only container counts as an ad in its own right, and is
  clicked by accessible label. The label match is scoped to those containers —
  a "Skip" anywhere else on the page is never touched.
- Unskippable ads are fast-forwarded **by playback rate first**, not by seeking.
  Seeking to the end forces the player to fetch a byte range it may not have,
  which is what produces a multi-second spinner; playing a 20 s ad at 16× costs
  no extra download and finishes in ~1.2 s. A seek is used only when the tail is
  already buffered, or as a 2.5 s fallback if the player refuses the rate change.

## Rebuilding

```bash
cd /home/amir/Projects/skip-ads-youtube
python3 - <<'PY'
import zipfile, os
files = ["manifest.json","background.js","rules_core.json","rules_strict.json",
         "content.js","content.css","popup.html","popup.css","popup.js"] + \
        [f"icons/icon{s}.png" for s in (16,32,48,128)]
with zipfile.ZipFile("yt-ad-skipper.zip","w",zipfile.ZIP_DEFLATED) as z:
    for f in files: z.write(f, f)
PY
```

## Releases and CI

`manifest.json`'s `version` is the single source of truth.

```
edit manifest version → commit → push to main
        ↓
GitHub Actions: run tests → build zip → tag v<version> → release with asset
```

`.github/workflows/release.yml` runs `tests/validate.js` and `tests/run.js`
first; a failing test publishes nothing. If the release for that version
already exists the job exits without doing anything, so re-pushing a branch or
re-running the workflow is safe.

Cutting a version:

```bash
# bump "version" in manifest.json, then
git commit -am "v2.1.1"
git push
```

`tools/build_zip.py` derives the file list from the manifest, so a new content
script, icon or ruleset is packaged automatically, and it writes fixed
timestamps so the same source produces a byte-identical zip.

## Limits and caveats

- Using ad blockers violates YouTube's Terms of Service. Personal use, your call.
- Not a general-purpose tracker blocker: rules are scoped to YouTube initiators.
- It does not decrypt, patch or modify YouTube's player code.
- If Strict mode breaks a video, that is expected behaviour, not a bug — turn it
  off. It is documented as risky on purpose.
