# WhyteNoise-X Native — JUCE VST3-Host Starter

A **starter**, not the full WhyteNoise-X DAW. It is a small native Windows app
that scans your VST3 plugins, loads **one at a time**, and plays it from
an on-screen MIDI keyboard. It has no arranger, no piano roll, no drums,
no looper — all of that lives in the Electron app in `src/`
(see the root README).

## What it does

- Scans installed VST3 plugins (`PluginListComponent`) and lists them.
- Loads the selected plugin (`AudioPluginFormatManager`) and opens its
  editor window.
- Routes the on-screen MIDI keyboard (and any MIDI input) through the
  plugin to your stereo speakers, 2-in / 2-out.
- Audio / MIDI device settings dialog (`Audio Device Settings` button).

## Build on Windows (Visual Studio 2022)

Prerequisites:

- **Visual Studio 2022** with the *Desktop development with C++*
  workload (MSVC v143, Windows 10/11 SDK).
- **CMake 3.22+** — install from https://cmake.org/download/ and tick
  *Add CMake to the system PATH*.
- **Git** (for the JUCE fetch below) and internet access on first configure.

Build:

```powershell
cd WhyteNoiseNativeDAW
cmake -S . -B build -G "Visual Studio 17 2022" -A x64
cmake --build build --config Release
```

The exe lands at `build\WhyteNoiseNativeDAW_artefacts\Release\WhyteNoiseNativeDAW.exe`.
Run it from there, or open `build\WhyteNoiseNativeDAW.sln` in Visual Studio and
press F5 (set the configuration to **Release**, and `WhyteNoiseNativeDAW` as the
startup project).

## Where does JUCE come from?

JUCE is **not** in this repo. `CMakeLists.txt` fetches it on first
configure with `FetchContent` from
https://github.com/juce-framework/JUCE.git (tag `9.0.6`). That needs
internet once; after that the checkout is cached under
`build\_deps\juce-src`.

If you'd rather vendor JUCE yourself, use a git submodule instead:

```powershell
git submodule add https://github.com/juce-framework/JUCE.git third_party/JUCE
```

then in `CMakeLists.txt` replace the `FetchContent_Declare` /
`FetchContent_MakeAvailable` block with:

```cmake
add_subdirectory (third_party/JUCE)
```

## Where are VST3 plugins scanned from?

The `PluginListComponent` scans the standard VST3 locations, including:

- `C:\Program Files\Common Files\VST3\`
- `C:\Program Files (x86)\Common Files\VST3\` (32-bit path, if present)

Install a VST3 there, restart WhyteNoiseNativeDAW, and it shows up in the
list. Select a row, click **Load VST3**, then play the keyboard at the
bottom. **Show Editor** re-opens the plugin's own window.

## Files

| File | What it is |
| --- | --- |
| `Main.cpp` | `JUCEApplication` entry point, one `MainWindow` holding the component. |
| `MainComponent.h` | Declares `MainComponent` (`juce::AudioAppComponent`) and every member the `.cpp` uses — supplied with the AI Studio upload, with explicit JUCE module includes (the correct form for a CMake build; there is no generated `JuceHeader.h` under CMake). |
| `MainComponent.cpp` | The uploaded AI Studio code, cleaned up (see below). |
| `CMakeLists.txt` | CMake project `WhyteNoiseNativeDAW`, C++17, `juce_add_gui_app`, `JUCE_PLUGINHOST_VST3=1`. |

## What was fixed vs the AI Studio upload

The uploaded `ai_studio_code.cpp` was `MainComponent.cpp` without its
header. Cleaning it up fixed four real problems:

1. **It could not compile as uploaded.** `keyboardComponent` was never
   constructed, and `juce::MidiKeyboardComponent` has no default
   constructor. The supplied header builds it from `keyboardState`
   in-class (and `keyboardState` is declared before it in the
   header — declaration order is construction order).
2. **The three buttons had no labels in the original `.cpp`.** They now
   carry labels from the header: *Audio / MIDI Settings*, *Load Selected
   VST3*, *Open VST3 UI*.
3. **Destructor order.** The upload destroyed the editor window *before*
   `shutdownAudio()` and nulled the plugin afterwards. The destructor
   now stops the audio thread first, then destroys the editor window,
   then the plugin — no audio callback can touch a destroyed plugin.
4. **Editor-window double-open.** `openPluginWindow()` used to build a
   second `DocumentWindow` around the same editor, destroying the first
   window (and its editor) while the new one still pointed at it. It
   now brings the existing window to the front.

The audio path itself (spin-locked `processBlock`, MIDI collection,
2-in/2-out) is unchanged from the upload.

## Known limitations

- One plugin at a time; loading another replaces the first.
- No plugin list persistence — the scan runs fresh every launch, and
  there is no saved `KnownPluginList` XML yet.
- No audio recording, no project save/load. That is the Electron DAW's
  job (`src/`).
