/**
 * WhyteNoise-X project file format (src/renderer/js/project.js).
 *
 * Loaded as a classic script BEFORE app.js (see README — ES modules are
 * deliberately avoided: Electron loads the renderer over file://, where
 * module scripts are unreliable). Exposes window.WhyteNoiseXProject.
 *
 * v2 format ("current", written by WhyteNoise-X):
 *   { format: 'whytenoise-x-project', version: 2, bpm, swing,
 *     drumBanks, pianoBanks, songTracks, synthState }
 *   - drumBanks:  4 banks x 8 channels x 16 steps, 0/1
 *   - pianoBanks: 4 banks x 16 steps, each step an array of MIDI notes
 *   - songTracks: { drum:  16 x (-1 empty | 0..3 bank A..D),
 *                   piano: 16 x (-1 empty | 0..3 bank A..D),
 *                   loop:  16 x (0 muted | 1 active) }
 *   - synthState: { instrument, octave, attack, decay, sustain,
 *                   release, cutoff, res }
 *
 * v1 format ("legacy", written by WhyteNoise-X 1.0.0):
 *   { bpm, swing, drumBanks, melodySteps, synthState }
 *   - melodySteps: 16 steps, each a MIDI note number or 0 for a rest.
 *     There was no pianoBanks and no songTracks, so a v1 file loaded
 *     with the old loader silently dropped the whole melody.
 *   migrateProject() converts v1 -> v2, preserving the melody in
 *   pianoBanks[0] (Piano Bank A).
 */
(function (global) {
  'use strict';

  var PROJECT_FORMAT = 'whytenoise-x-project';
  var PROJECT_VERSION = 2;

  var INSTRUMENTS = ['epiano', 'supersaw', 'sub808', 'strings', 'organ', 'pluck', 'acid', 'pad'];

  // Slider ranges from src/renderer/index.html — legacy synth values are
  // clamped to these so a loaded project can never push a control (or the
  // filter in noteOn) outside what the UI supports.
  var SYNTH_RANGES = {
    attack: [0.005, 1.2], decay: [0.05, 2.0], sustain: [0, 1],
    release: [0.05, 2.5], cutoff: [120, 14000], res: [0.5, 18]
  };

  var DEFAULT_SYNTH_STATE = {
    instrument: 'epiano', octave: 3,
    attack: 0.01, decay: 0.25, sustain: 0.55, release: 0.35,
    cutoff: 4500, res: 2.0
  };

  // The filled 16-bar arrangement that used to be hard-coded as the
  // timeline's initial state. It now only appears when the user clicks
  // "Demo Arrangement"; a fresh timeline starts empty.
  var DEMO_SONG_TRACKS = {
    drum:  [0, 0, 0, 0, 1, 1, 1, 1, 0, 0, 1, 1, 0, 0, 1, 1],
    piano: [0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 1],
    loop:  [0, 0, 0, 0, 1, 1, 1, 1, 0, 0, 0, 0, 1, 1, 1, 1]
  };

  function clampNum(v, min, max, fallback) {
    var n = Number(v);
    if (!isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  }
  function clone(obj) { return JSON.parse(JSON.stringify(obj)); }

  function createEmptySongTracks() {
    return {
      drum: Array(16).fill(-1),
      piano: Array(16).fill(-1),
      loop: Array(16).fill(0)
    };
  }
  function cloneSongTracks(tracks) { return clone(tracks); }

  function normalizeSongTracks(raw) {
    var out = createEmptySongTracks();
    if (!raw || typeof raw !== 'object') return out;
    ['drum', 'piano'].forEach(function (key) {
      if (!Array.isArray(raw[key])) return;
      for (var i = 0; i < 16; i++) {
        var v = parseInt(raw[key][i], 10);
        out[key][i] = isFinite(v) ? Math.min(3, Math.max(-1, v)) : -1;
      }
    });
    if (Array.isArray(raw.loop)) {
      for (var j = 0; j < 16; j++) out.loop[j] = raw.loop[j] ? 1 : 0;
    }
    return out;
  }

  function normalizeDrumBanks(raw) {
    var empty = Array.from({ length: 4 }, function () {
      return Array.from({ length: 8 }, function () { return Array(16).fill(0); });
    });
    if (!Array.isArray(raw)) return empty;
    for (var b = 0; b < 4; b++) {
      if (!Array.isArray(raw[b])) continue;
      for (var ch = 0; ch < 8; ch++) {
        if (!Array.isArray(raw[b][ch])) continue;
        for (var s = 0; s < 16; s++) {
          empty[b][ch][s] = raw[b][ch][s] ? 1 : 0;
        }
      }
    }
    return empty;
  }

  function normalizePianoBanks(raw) {
    var empty = Array.from({ length: 4 }, function () {
      return Array.from({ length: 16 }, function () { return []; });
    });
    if (!Array.isArray(raw)) return empty;
    for (var b = 0; b < 4; b++) {
      if (!Array.isArray(raw[b])) continue;
      for (var s = 0; s < 16; s++) {
        if (!Array.isArray(raw[b][s])) continue;
        var notes = raw[b][s]
          .map(function (n) { return parseInt(n, 10); })
          .filter(function (n) { return isFinite(n) && n >= 0 && n <= 127; });
        empty[b][s] = notes.filter(function (n, i, a) { return a.indexOf(n) === i; });
      }
    }
    return empty;
  }

  // Legacy v1: 16 monophonic steps, MIDI note or 0 = rest.
  // -> v2: the melody becomes Piano Bank A (bank 0), one note per step;
  // banks B-D stay empty.
  function melodyStepsToPianoBanks(steps) {
    var banks = Array.from({ length: 4 }, function () {
      return Array.from({ length: 16 }, function () { return []; });
    });
    if (!Array.isArray(steps)) return banks;
    for (var i = 0; i < 16; i++) {
      var n = parseInt(steps[i], 10);
      if (isFinite(n) && n > 0 && n <= 127) banks[0][i] = [n];
    }
    return banks;
  }

  function normalizeSynthState(raw) {
    var out = clone(DEFAULT_SYNTH_STATE);
    if (!raw || typeof raw !== 'object') return out;
    if (INSTRUMENTS.indexOf(raw.instrument) !== -1) out.instrument = raw.instrument;
    out.octave = Math.round(clampNum(raw.octave, 1, 6, out.octave));
    Object.keys(SYNTH_RANGES).forEach(function (key) {
      out[key] = clampNum(raw[key], SYNTH_RANGES[key][0], SYNTH_RANGES[key][1], out[key]);
    });
    return out;
  }

  function isLegacy(raw) {
    return Array.isArray(raw.melodySteps) && !Array.isArray(raw.pianoBanks);
  }

  function migrateProject(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new TypeError('Not a WhyteNoise-X project file (expected a JSON object).');
    }
    var legacy = isLegacy(raw);
    var pianoBanks = legacy
      ? melodyStepsToPianoBanks(raw.melodySteps)
      : normalizePianoBanks(raw.pianoBanks);
    // Legacy files have no arrangement: the timeline starts empty and the
    // melody lives in Piano Bank A, which plays in PAT mode. Drag "Piano A"
    // onto the timeline to place it in a song.
    var songTracks = legacy ? createEmptySongTracks() : normalizeSongTracks(raw.songTracks);
    return {
      format: PROJECT_FORMAT,
      version: PROJECT_VERSION,
      bpm: Math.round(clampNum(raw.bpm, 40, 240, 124)),
      swing: clampNum(raw.swing, 0, 0.4, 0),
      drumBanks: normalizeDrumBanks(raw.drumBanks),
      pianoBanks: pianoBanks,
      songTracks: songTracks,
      synthState: normalizeSynthState(raw.synthState),
      sourceFormat: legacy ? 'legacy-v1' : 'v2'
    };
  }

  function serializeProject(state) {
    var migrated = migrateProject(state);
    delete migrated.sourceFormat;
    return migrated;
  }

  global.WhyteNoiseXProject = {
    PROJECT_FORMAT: PROJECT_FORMAT,
    PROJECT_VERSION: PROJECT_VERSION,
    INSTRUMENTS: INSTRUMENTS,
    DEFAULT_SYNTH_STATE: DEFAULT_SYNTH_STATE,
    DEMO_SONG_TRACKS: DEMO_SONG_TRACKS,
    createEmptySongTracks: createEmptySongTracks,
    cloneSongTracks: cloneSongTracks,
    normalizeSongTracks: normalizeSongTracks,
    normalizeDrumBanks: normalizeDrumBanks,
    normalizePianoBanks: normalizePianoBanks,
    melodyStepsToPianoBanks: melodyStepsToPianoBanks,
    normalizeSynthState: normalizeSynthState,
    migrateProject: migrateProject,
    serializeProject: serializeProject
  };
})(typeof window !== 'undefined' ? window : globalThis);
