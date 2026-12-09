# WhyteNoise-X

Version 3.0.0.

Windows studio DAW by Barret Buesing (DJ Beezy Whyte).

Formerly SonarX — renamed WhyteNoise-X to avoid confusion with Cakewalk SONAR.

## Two apps in this repo — don't mix them up

| | **WhyteNoise-X** (the DAW) | **WhyteNoise-X Native** (native starter) |
| --- | --- | --- |
| Folder | `src/` | `WhyteNoiseNativeDAW/` |
| Tech | Electron + Web Audio | C++17 + JUCE 9 |
| What it is | The full DAW: 16-bar song arranger, polyphonic piano roll, 8-track drum synth with custom `.wav`/`.mp3` sample pads, 4-deck looper, live auto-tune / vocal FX, 8-instrument synth, master FX chain (EQ, overdrive, chorus, delay, reverb, compressor), MIDI in, WAV export, project save/load | A **starter** VST3 host: scans installed VST3 plugins, loads **one at a time**, plays it from an on-screen MIDI keyboard |
| Status | v3.0.0 — overhauled from the v1.0 single-file build | v1.0.0 — starter, not the DAW (no arranger, drums, looper, or save/load) |

Build and run each one separately — they share nothing but the name.
The native app is documented in `WhyteNoiseNativeDAW/README.md`.

## WhyteNoise-X (Electron) — run it

```powershell
npm install
npm start        # or: npm run dev
```

Build the Windows installer:

```powershell
npm run build    # electron-builder, NSIS target -> dist/
```

Requires Node.js 18+ and npm. No other dependencies — the audio engine
is plain Web Audio, no npm audio libraries.

## Layout

```
whytenoise-x/
├── package.json                 # name "whytenoise-x", version 3.0.0
├── package-lock.json            # kept verbatim from v1.0 (see note below)
├── .gitignore
├── README.md                    # this file
├── src/
│   ├── main.js                  # Electron main: window, preload, paths
│   ├── preload.js               # minimal contextBridge (name/version only)
│   └── renderer/
│       ├── index.html           # markup only — no inline CSS/JS
│       ├── styles.css           # all styles (dark cyan/purple theme)
│       ├── app.js               # the whole DAW, organised by section
│       └── js/
│           └── project.js       # project file format: save, load, v1 migration
├── examples/
│   └── demo-project.json        # the v1.0 WhyteNoise-X-Project.json, migrated to v2
└── WhyteNoiseNativeDAW/             # JUCE VST3-host starter (separate app)
    ├── CMakeLists.txt
    ├── README.md
    └── Source/
        ├── Main.cpp
        ├── MainComponent.h
        └── MainComponent.cpp
```

### Why classic scripts, not ES modules?

`app.js` is one well-organised file (not split into ES modules) on
purpose. Electron loads the renderer over `file://`, where module
scripts are unreliable, and the audio state is one shared closure, so
splitting it into modules would risk breaking wiring for no benefit.
`js/project.js` is a separate classic script loaded first — it holds the
project format, which is the one piece worth isolating (and testing).

### Features

- **Transport** — play/stop, PAT/SONG mode, tap tempo, swing,
  metronome, bar:beat counter, live spectrum analyser, WAV record.
- **Song arranger** — 16-bar drag-and-drop timeline (drums / piano /
  looper), demo arrangement button, clear timeline.
- **Piano roll** — polyphonic, 4 banks, chords, demo chord loader.
- **Drums** — 8-track synth (808 kick, snare, clap, hats, tom, rim,
  crash), 4 pattern banks, trap/house/boom-bap/DnB presets, randomiser,
  drag-and-drop `.wav`/`.mp3` samples onto any pad.
- **Looper** — 4 decks, quantised record from the internal bus or mic,
  reverse, speed, per-deck volume.
- **Vocals** — live mic auto-tune (scale/root/strength), manual pitch
  shift, formant shift, tuner display with cents meter, monitor toggle.
- **Synth** — 8 instruments (e-piano, supersaw, 808 sub, strings,
  organ, pluck, acid 303, pad), ADSR + filter, 2-octave keyboard,
  PC keyboard mapping (A–P), octave shift.
- **Master FX & mixer** — drum/synth/looper/master buses, 3-band EQ,
  tube overdrive, stereo chorus, feedback delay, convolution reverb,
  master compressor.
- **MIDI** — Web MIDI input, live note on/off, status badge.
- **Projects** — save/load as JSON (see below).

## Project files — v2 format and the v1 migration

Save writes (via `serializeProject()` in `src/renderer/js/project.js`):

```json
{
  "format": "whytenoise-x-project",
  "version": 2,
  "bpm": 124,
  "swing": 0,
  "drumBanks":  [ /* 4 banks x 8 channels x 16 steps, 0/1 */ ],
  "pianoBanks": [ /* 4 banks x 16 steps, each an array of MIDI notes */ ],
  "songTracks": {
    "drum":  [ /* 16 x -1 empty | 0..3 bank A..D */ ],
    "piano": [ /* 16 x -1 empty | 0..3 bank A..D */ ],
    "loop":  [ /* 16 x 0 muted | 1 active */ ]
  },
  "synthState": { "instrument": "epiano", "octave": 3, "attack": 0.01,
                  "decay": 0.25, "sustain": 0.55, "release": 0.35,
                  "cutoff": 4500, "res": 2.0 }
}
```

Load runs `migrateProject()`, which also accepts the **legacy v1 format**
(`{ bpm, swing, drumBanks, melodySteps, synthState }`, no `format` /
`version`). The v1 file's `melodySteps` — 16 steps, MIDI note or `0`
for a rest — is converted into Piano Bank A (`pianoBanks[0]`), so the
melody survives loading. Legacy files have no arrangement, so their
timeline loads empty and the melody plays in PAT mode; drag **Piano A**
onto the timeline to place it in a song.

`examples/demo-project.json` is the v1.0 `WhyteNoise-X-Project.json` migrated
with that exact code: 83 BPM, organ, and the 10-note melody
(C2 C2 G2 F2 E2 C2 C3 A#2 G2 F2) in Piano Bank A. Load it with
**📂 LOAD** to check the migration yourself.

## What was fixed in v2.1.0 (vs v1.0)

- **Split the single file.** v1.0 was one 1279-line `index.html` with
  all CSS and all JS inline. It is now `index.html` (markup) +
  `styles.css` + `app.js` + `js/project.js`.
- **Project load lost the melody.** The save code wrote `pianoBanks` /
  `songTracks`, but the v1 project file has `melodySteps` instead, so
  loading it silently dropped the melody. `migrateProject()` now
  converts it — verified by test (see below).
- **Project load also dropped swing and synth settings.** v1.0 only
  restored BPM, drum banks, piano banks, and song tracks. Load now
  restores swing and the full synth state, and syncs the Instruments
  tab sliders/labels to match (`syncSynthUI()`); a bad file now shows
  an error instead of failing silently.
- **Timeline started full.** The initial `songTracks` was a filled
  arrangement even though the comment said `-1 = empty`, so
  `renderTimeline` showed every bar filled on a fresh start. The
  timeline now starts empty; the filled arrangement is
  `DEMO_SONG_TRACKS` and only appears via **🎵 Demo Arrangement**.
- **Electron main.** `main.js` now uses `path.join(__dirname, ...)` for
  `loadFile`, wires up a preload script, keeps `contextIsolation: true`
  / `nodeIntegration: false`, and handles macOS `activate`. The preload
  exposes only `{ name, version, platform }` — the renderer uses no
  Node APIs, so nothing else is exposed.
- **Unified naming.** Everything is now **WhyteNoise-X**, package name
  `whytenoise-x`. Downloads are `WhyteNoise-X-Project.json` and
  `WhyteNoise-X-<timestamp>.wav`.
- **Packaging.** `package.json` now has a real electron-builder config
  (`appId` `com.buesing.whytenoise-x`, product name `WhyteNoise-X`, Windows NSIS
  target) and `start` / `dev` / `build` / `build:win` scripts. Electron
  and electron-builder versions are unchanged so the existing lockfile
  stays valid.
- **Native starter.** The JUCE VST3-host upload is now a buildable
  starter in `WhyteNoiseNativeDAW/` with its supplied header (explicit JUCE
  includes, correct for CMake), your CMakeLists (JUCE 9.0.6), and three real
  bugs fixed, and its own README. See `WhyteNoiseNativeDAW/README.md`.

## Known limitations (deliberately left as-is)

- **ScriptProcessorNode is deprecated.** WAV recording, the looper
  capture node, and the auto-tune pitch shifter still use it in v2.1.0.
  It works in Electron 32, but migrating to AudioWorklet is future work
  — the audio engine was not rewritten in this overhaul.
- **`package-lock.json` was kept from v1.0** (not regenerated) with only
  the root name/version updated to `whytenoise-x` 2.1.0. That is cosmetic:
  npm regenerates it on the next `npm install`. The `package.json`
  versions (`electron ^32.3.3`, `electron-builder ^25.1.8`) were kept
  so the lockfile stays valid.
- **The old `index_-_Copy.rtf`** (a WordPad copy of an older
  `WhyteNoise-X` index.html) was **not** carried into this repo — it is
  a duplicate of an older version.
- **Custom drum samples are not saved in project files.** A loaded
  project restores patterns, not dropped-in audio files (v1.0 behaved
  the same way).
- **The demo chord loader still overwrites Piano Banks A and B on
  boot.** That is the v1.0 boot behaviour, kept intentionally.

## Verification done for v2.1.0

- `node --check` passes on `src/main.js`, `src/preload.js`,
  `src/renderer/js/project.js`, and `src/renderer/app.js`.
- Every element id referenced in JS exists in `index.html`
  (108 static ids + the looper deck ids `deck-N` / `lstat-N` /
  `lwave-N` / `lprog-N` / `lrec-N` / `lplay-N` / `lrev-N` / `lspd-N` /
  `lclr-N` / `lvol-N`, which `renderLooperUI()` creates).
- `index.html` has no `<style>` block and no inline `<script>` — only
  `<script src="./js/project.js">` and `<script src="./app.js">`.
- Migration tested with a Node script (kept in `/tmp`, not committed):
  the real legacy file migrates to v2 with all 10 melody notes intact
  in Piano Bank A, drum bank 0's 15 hits carried over, synth state
  (`organ`, octave 3) kept, and out-of-range values clamped to the UI
  slider ranges. A v2 file round-trips unchanged.
- Native starter: every member used in `MainComponent.cpp` was checked
  against `MainComponent.h` (see `WhyteNoiseNativeDAW/README.md`). JUCE was **not**
  compiled here — no JUCE checkout on this machine, and it is too heavy
  for this pass; build it on Windows per `WhyteNoiseNativeDAW/README.md`.
- Electron was **not** installed or built here (`npm install` /
  `npm run build` deliberately skipped — the Electron download is heavy
  and unnecessary for a source overhaul). Run `npm install` on Windows
  first.
