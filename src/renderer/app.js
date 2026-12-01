/**
 * WhyteNoise-X — renderer.
 *
 * Single well-organised classic script (loaded after js/project.js).
 * It was deliberately NOT split into ES modules: Electron loads this
 * page over file://, where module scripts are unreliable, and the
 * audio state is one shared closure, so splitting would risk breaking
 * wiring for no benefit. Sections are marked with banner comments.
 *
 * Fixes vs v1.0 (see README for the full list):
 *  - Timeline starts EMPTY; the filled arrangement is DEMO_SONG_TRACKS.
 *  - Save writes the v2 format; Load runs migrateProject(), so legacy
 *    v1 files (melodySteps) keep their melody, and swing + synth
 *    settings are restored too (v1.0 dropped both on load).
 *  - WAV / project downloads are named WhyteNoise-X-*, not WhyteNoise-X-Ultra-*.
 */
(() => {
  // Project-format helpers live in js/project.js (loaded first).
  if (!window.WhyteNoiseXProject) throw new Error('WhyteNoiseXProject failed to load (js/project.js missing).');
  const { migrateProject, serializeProject, createEmptySongTracks, cloneSongTracks, DEMO_SONG_TRACKS } = window.WhyteNoiseXProject;
  // ================= AUDIO CORE =================
  let ctx=null, drumBus, synthBus, looperBus, vocalBus, internalTap, masterInput, masterGain, analyser;
  let eqLow, eqMid, eqHigh, distShaper, distDry, distWet, chorDelay, chorLfo, chorWet, delNode, delFb, delWet, revNode, revWet, compressor;
  let noiseBuffer=null, micStreamNode=null, wavNode=null, wavRecording=false, wavChunksL=[], wavChunksR=[];
  let formantF1, formantF2, vocalMonGain;

  function initAudio() {
    if (ctx) { if (ctx.state === 'suspended') ctx.resume(); return; }
    ctx = new (window.AudioContext || window.webkitAudioContext)();
    noiseBuffer = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const out = noiseBuffer.getChannelData(0);
    for (let i=0;i<out.length;i++) out[i] = Math.random()*2 - 1;

    drumBus = ctx.createGain(); drumBus.gain.value = 0.85;
    synthBus = ctx.createGain(); synthBus.gain.value = 0.80;
    looperBus = ctx.createGain(); looperBus.gain.value = 0.90;
    vocalBus = ctx.createGain(); vocalBus.gain.value = 1.0;
    vocalMonGain = ctx.createGain(); vocalMonGain.gain.value = 0.0; // safe default off
    internalTap = ctx.createGain();
    masterInput = ctx.createGain();
    masterGain = ctx.createGain(); masterGain.gain.value = 0.90;

    drumBus.connect(internalTap); synthBus.connect(internalTap); vocalBus.connect(internalTap);
    drumBus.connect(masterInput); synthBus.connect(masterInput); looperBus.connect(masterInput);
    vocalBus.connect(vocalMonGain); vocalMonGain.connect(masterInput);

    eqLow = ctx.createBiquadFilter(); eqLow.type='lowshelf'; eqLow.frequency.value=100;
    eqMid = ctx.createBiquadFilter(); eqMid.type='peaking'; eqMid.frequency.value=1000;
    eqHigh = ctx.createBiquadFilter(); eqHigh.type='highshelf'; eqHigh.frequency.value=8000;
    masterInput.connect(eqLow); eqLow.connect(eqMid); eqMid.connect(eqHigh);

    const distOut = ctx.createGain();
    distDry = ctx.createGain(); distWet = ctx.createGain(); distWet.gain.value=0;
    distShaper = ctx.createWaveShaper(); distShaper.curve = makeDistCurve(0); distShaper.oversample='4x';
    eqHigh.connect(distDry); distDry.connect(distOut);
    eqHigh.connect(distShaper); distShaper.connect(distWet); distWet.connect(distOut);

    const chorOut = ctx.createGain(); distOut.connect(chorOut);
    chorDelay = ctx.createDelay(0.1); chorDelay.delayTime.value=0.022;
    chorLfo = ctx.createOscillator(); chorLfo.frequency.value=1.5;
    const clg = ctx.createGain(); clg.gain.value=0.004;
    chorWet = ctx.createGain(); chorWet.gain.value=0;
    chorLfo.connect(clg); clg.connect(chorDelay.delayTime); chorLfo.start();
    distOut.connect(chorDelay); chorDelay.connect(chorWet); chorWet.connect(chorOut);

    const delOut = ctx.createGain(); chorOut.connect(delOut);
    delNode = ctx.createDelay(2.0); delNode.delayTime.value=0.375;
    delFb = ctx.createGain(); delFb.gain.value=0.35;
    delWet = ctx.createGain(); delWet.gain.value=0.15;
    chorOut.connect(delNode); delNode.connect(delFb); delFb.connect(delNode);
    delNode.connect(delWet); delWet.connect(delOut);

    const revOut = ctx.createGain(); delOut.connect(revOut);
    revNode = ctx.createConvolver(); revNode.buffer = createReverbIR(2.2, 2.5);
    revWet = ctx.createGain(); revWet.gain.value=0.18;
    delOut.connect(revNode); revNode.connect(revWet); revWet.connect(revOut);

    compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -12; compressor.ratio.value = 4;
    analyser = ctx.createAnalyser(); analyser.fftSize = 256;

    revOut.connect(compressor); compressor.connect(masterGain);
    masterGain.connect(analyser); analyser.connect(ctx.destination);

    wavNode = ctx.createScriptProcessor(4096, 2, 2);
    masterGain.connect(wavNode); wavNode.connect(ctx.destination);
    wavNode.onaudioprocess = (e) => {
      if (!wavRecording) return;
      wavChunksL.push(new Float32Array(e.inputBuffer.getChannelData(0)));
      wavChunksR.push(new Float32Array(e.inputBuffer.getChannelData(1)));
    };

    setupLooperCaptureNode();
    startSpectrum();
  }
  function makeDistCurve(a){const k=a*3,n=44100,c=new Float32Array(n);for(let i=0;i<n;i++){const x=i*2/n-1;c[i]=a===0?x:((3+k)*x*20*Math.PI/180)/(Math.PI+k*Math.abs(x));}return c;}
  function createReverbIR(dur,dec){const len=Math.floor(ctx.sampleRate*dur),ir=ctx.createBuffer(2,len,ctx.sampleRate);for(let c=0;c<2;c++){const ch=ir.getChannelData(c);for(let i=0;i<len;i++)ch[i]=(Math.random()*2-1)*Math.pow(1-i/len,dec);}return ir;}

  // ================= LIVE VOCAL AUTO-TUNE & FORMANT DSP =================
  const SCALES = {
    major:[0,2,4,5,7,9,11], minor:[0,2,3,5,7,8,10],
    pentatonic:[0,3,5,7,10], chromatic:[0,1,2,3,4,5,6,7,8,9,10,11]
  };
  let atEnabled = true, vocalActive = false, vocalMonitor = false;
  let atRoot = 0, atScale = 'minor', atStrength = 0.9, atSemi = 0, atFormant = 0;

  function detectPitch(buf, sr) {
    let rms = 0;
    for (let i=0;i<buf.length;i++) rms += buf[i]*buf[i];
    if (Math.sqrt(rms / buf.length) < 0.012) return -1;
    let bestOff = -1, bestCorr = 0;
    const minOff = Math.floor(sr / 900), maxOff = Math.floor(sr / 75);
    for (let off = minOff; off < Math.min(maxOff, buf.length / 2); off++) {
      let corr = 0;
      for (let i = 0; i < buf.length / 2; i++) corr += buf[i] * buf[i + off];
      if (corr > bestCorr) { bestCorr = corr; bestOff = off; }
    }
    return bestOff > 0 ? sr / bestOff : -1;
  }

  function snapMidiToScale(midiFloat) {
    const allowed = SCALES[atScale];
    let best = Math.round(midiFloat), minDiff = 999;
    const base = Math.floor(midiFloat);
    for (let cand = base - 2; cand <= base + 2; cand++) {
      const pc = ((cand - atRoot) % 12 + 12) % 12;
      if (allowed.includes(pc)) {
        const d = Math.abs(cand - midiFloat);
        if (d < minDiff) { minDiff = d; best = cand; }
      }
    }
    return best;
  }

  async function initVocalMic() {
    initAudio();
    if (micStreamNode) return true;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation:false, noiseSuppression:false, autoGainControl:false } });
      micStreamNode = ctx.createMediaStreamSource(stream);

      // Granular Dual-Window Pitch Shifter + Autocorrelation Auto-Tune
      const bufSize = 4096, winSize = 1024;
      const ring = new Float32Array(bufSize);
      let writeIdx = 0, ph1 = 0, ph2 = winSize / 2, smoothRatio = 1.0;

      const atProc = ctx.createScriptProcessor(2048, 1, 1);
      atProc.onaudioprocess = (e) => {
        const inp = e.inputBuffer.getChannelData(0);
        const out = e.outputBuffer.getChannelData(0);

        let ratio = Math.pow(2, atSemi / 12);
        if (atEnabled) {
          const hz = detectPitch(inp, ctx.sampleRate);
          if (hz > 75 && hz < 900) {
            const midiF = 69 + 12 * Math.log2(hz / 440);
            const target = snapMidiToScale(midiF);
            const diffSemis = target - midiF;
            const autoRatio = Math.pow(2, (diffSemis * atStrength) / 12);
            ratio *= autoRatio;

            // Update Tuner UI
            const inN = NOTE_NAMES[((Math.round(midiF)%12)+12)%12] + (Math.floor(Math.round(midiF)/12)-1);
            const outN = NOTE_NAMES[((target%12)+12)%12] + (Math.floor(target/12)-1);
            document.getElementById('tunerIn').textContent = inN;
            document.getElementById('tunerOut').textContent = outN;
            document.getElementById('tunerHz').textContent = hz.toFixed(1) + ' Hz';
            const centsPct = Math.max(5, Math.min(95, 50 + diffSemis * 45));
            document.getElementById('centsNeedle').style.left = centsPct + '%';
          }
        }
        smoothRatio += (ratio - smoothRatio) * 0.35;

        for (let i = 0; i < inp.length; i++) {
          ring[writeIdx] = inp[i];
          if (Math.abs(smoothRatio - 1.0) < 0.002) {
            out[i] = inp[i];
          } else {
            const r1 = (writeIdx - ph1 + bufSize) % bufSize;
            const r2 = (writeIdx - ph2 + bufSize) % bufSize;
            const i1 = Math.floor(r1), f1 = r1 - i1;
            const i2 = Math.floor(r2), f2 = r2 - i2;
            const s1 = ring[i1]*(1-f1) + ring[(i1+1)%bufSize]*f1;
            const s2 = ring[i2]*(1-f2) + ring[(i2+1)%bufSize]*f2;
            const w1 = 0.5 * (1 - Math.cos(2 * Math.PI * (ph1 / winSize)));
            const w2 = 0.5 * (1 - Math.cos(2 * Math.PI * (ph2 / winSize)));
            out[i] = s1 * w1 + s2 * w2;

            const step = 1 - smoothRatio;
            ph1 = (ph1 + step + winSize) % winSize;
            ph2 = (ph2 + step + winSize) % winSize;
          }
          writeIdx = (writeIdx + 1) % bufSize;
        }
      };

      // Formant Resonator Bank (Shifts Vocal Tract Brightness/Depth)
      formantF1 = ctx.createBiquadFilter(); formantF1.type='peaking'; formantF1.frequency.value=700; formantF1.Q.value=2.2;
      formantF2 = ctx.createBiquadFilter(); formantF2.type='peaking'; formantF2.frequency.value=1800; formantF2.Q.value=2.0;

      micStreamNode.connect(atProc);
      atProc.connect(formantF1);
      formantF1.connect(formantF2);
      formantF2.connect(vocalBus);

      vocalActive = true;
      document.getElementById('btnVocalStart').classList.add('green-active');
      document.getElementById('btnVocalStart').textContent = '🎙 MIC LIVE';
      document.getElementById('micStatus').textContent = 'Mic Active';
      return true;
    } catch (err) {
      alert('Microphone permission denied or requires localhost/Electron app mode.');
      return false;
    }
  }

  function updateFormantFilters() {
    if (!formantF1) return;
    const f = atFormant; // -50 to +50
    formantF1.frequency.value = 700 * Math.pow(2, f / 60);
    formantF1.gain.value = Math.abs(f) * 0.16;
    formantF2.frequency.value = 1800 * Math.pow(2, f / 55);
    formantF2.gain.value = f * 0.18;
  }

  // ================= DRUM MACHINE + CUSTOM SAMPLE PADS =================
  const DRUMS = [
    { id:'kick',  name:'808 Kick',    color:'#ff2e55', vol:.95, tune:1, mute:false, solo:false, sample:null, sampleName:null },
    { id:'snare', name:'Snare',       color:'#ff9f1c', vol:.85, tune:1, mute:false, solo:false, sample:null, sampleName:null },
    { id:'clap',  name:'Studio Clap', color:'#facc15', vol:.80, tune:1, mute:false, solo:false, sample:null, sampleName:null },
    { id:'ch',    name:'Closed Hat',  color:'#00e5ff', vol:.65, tune:1, mute:false, solo:false, sample:null, sampleName:null },
    { id:'oh',    name:'Open Hat',    color:'#38bdf8', vol:.60, tune:1, mute:false, solo:false, sample:null, sampleName:null },
    { id:'tom',   name:'Low Tom',     color:'#a855f7', vol:.80, tune:1, mute:false, solo:false, sample:null, sampleName:null },
    { id:'rim',   name:'Cowbell/Rim', color:'#00e676', vol:.65, tune:1, mute:false, solo:false, sample:null, sampleName:null },
    { id:'crash', name:'Crash Cym',   color:'#ec4899', vol:.55, tune:1, mute:false, solo:false, sample:null, sampleName:null }
  ];
  let currentDrumBank = 0, pendingSamplePad = 0;
  let drumBanks = Array.from({length:4}, () => Array.from({length:8}, () => Array(16).fill(0)));

  async function loadSampleIntoPad(padIdx, file) {
    initAudio();
    try {
      const arr = await file.arrayBuffer();
      const decoded = await ctx.decodeAudioData(arr);
      DRUMS[padIdx].sample = decoded;
      DRUMS[padIdx].sampleName = file.name.replace(/\.[^.]+$/, '');
      renderDrumGrid();
      triggerDrum(padIdx, ctx.currentTime);
    } catch { alert('Could not decode audio file. Try a standard .wav or .mp3.'); }
  }

  function triggerDrum(idx, time) {
    initAudio();
    const d = DRUMS[idx];
    const anySolo = DRUMS.some(x => x.solo);
    if (d.mute || (anySolo && !d.solo)) return;

    const g = ctx.createGain();
    g.gain.setValueAtTime(d.vol, time);
    g.connect(drumBus);

    // Custom Uploaded Sample Playback!
    if (d.sample) {
      const src = ctx.createBufferSource();
      src.buffer = d.sample;
      src.playbackRate.setValueAtTime(d.tune, time);
      src.connect(g);
      src.start(time);
      return;
    }

    const t = d.tune;
    if (d.id==='kick') {
      const o=ctx.createOscillator(); o.type='sine';
      o.frequency.setValueAtTime(160*t,time); o.frequency.exponentialRampToValueAtTime(42*t,time+0.11);
      g.gain.exponentialRampToValueAtTime(0.001,time+0.44);
      o.connect(g); o.start(time); o.stop(time+0.45);
    } else if (d.id==='snare') {
      const o=ctx.createOscillator(), og=ctx.createGain(); o.type='triangle';
      o.frequency.setValueAtTime(200*t,time); o.frequency.exponentialRampToValueAtTime(95*t,time+0.08);
      og.gain.setValueAtTime(0.6,time); og.gain.exponentialRampToValueAtTime(0.001,time+0.12);
      o.connect(og); og.connect(g); o.start(time); o.stop(time+0.13);
      const n=ctx.createBufferSource(), f=ctx.createBiquadFilter(), ng=ctx.createGain();
      n.buffer=noiseBuffer; f.type='highpass'; f.frequency.value=1100*t;
      ng.gain.setValueAtTime(0.9,time); ng.gain.exponentialRampToValueAtTime(0.001,time+0.19);
      n.connect(f); f.connect(ng); ng.connect(g); n.start(time); n.stop(time+0.2);
    } else if (d.id==='clap') {
      [0,0.011,0.023].forEach((off,k)=>{
        const n=ctx.createBufferSource(), f=ctx.createBiquadFilter(), ng=ctx.createGain();
        n.buffer=noiseBuffer; f.type='bandpass'; f.frequency.value=1350*t; f.Q.value=1.4;
        const dur=k===2?0.22:0.03;
        ng.gain.setValueAtTime(0.75,time+off); ng.gain.exponentialRampToValueAtTime(0.001,time+off+dur);
        n.connect(f); f.connect(ng); ng.connect(g); n.start(time+off); n.stop(time+off+dur+0.01);
      });
    } else if (d.id==='ch' || d.id==='oh') {
      const dur = d.id==='ch'?0.055:0.34;
      const n=ctx.createBufferSource(), f=ctx.createBiquadFilter(), ng=ctx.createGain();
      n.buffer=noiseBuffer; f.type='highpass'; f.frequency.value=7200*t;
      ng.gain.setValueAtTime(0.7,time); ng.gain.exponentialRampToValueAtTime(0.001,time+dur);
      n.connect(f); f.connect(ng); ng.connect(g); n.start(time); n.stop(time+dur+0.01);
    } else if (d.id==='tom') {
      const o=ctx.createOscillator(); o.type='sine';
      o.frequency.setValueAtTime(145*t,time); o.frequency.exponentialRampToValueAtTime(62*t,time+0.22);
      g.gain.exponentialRampToValueAtTime(0.001,time+0.26);
      o.connect(g); o.start(time); o.stop(time+0.27);
    } else if (d.id==='rim') {
      [540,800].forEach(fq=>{
        const o=ctx.createOscillator(), f=ctx.createBiquadFilter(), og=ctx.createGain();
        o.type='square'; o.frequency.value=fq*t; f.type='bandpass'; f.frequency.value=1100*t;
        og.gain.setValueAtTime(0.4,time); og.gain.exponentialRampToValueAtTime(0.001,time+0.14);
        o.connect(f); f.connect(og); og.connect(g); o.start(time); o.stop(time+0.15);
      });
    } else {
      const n=ctx.createBufferSource(), f=ctx.createBiquadFilter(), ng=ctx.createGain();
      n.buffer=noiseBuffer; f.type='highpass'; f.frequency.value=4200*t;
      ng.gain.setValueAtTime(0.65,time); ng.gain.exponentialRampToValueAtTime(0.001,time+0.9);
      n.connect(f); f.connect(ng); ng.connect(g); n.start(time); n.stop(time+0.95);
    }
  }

  function renderDrumGrid() {
    const container = document.getElementById('drumGrid');
    container.innerHTML = '';
    const pat = drumBanks[currentDrumBank];
    DRUMS.forEach((d, ch) => {
      const row = document.createElement('div'); row.className = 'drum-row';
      const label = document.createElement('div');
      label.className = 'drum-name' + (d.sample ? ' custom' : '');
      label.style.borderLeftColor = d.sample ? '#00e676' : d.color;
      label.title = 'Click to audition, or Drag & Drop a .WAV/.MP3 file here';
      label.innerHTML = `<span class="fname">${d.sampleName || d.name}</span><span style="display:flex;gap:2px"><button class="mini-btn up" title="Upload Sample">📂</button>${d.sample?'<button class="mini-btn rst" title="Reset to Synth">↺</button>':''}</span>`;
      label.onclick = (e) => {
        if (e.target.classList.contains('up')) { pendingSamplePad = ch; document.getElementById('sampleFileInput').click(); return; }
        if (e.target.classList.contains('rst')) { d.sample=null; d.sampleName=null; renderDrumGrid(); return; }
        triggerDrum(ch, ctx ? ctx.currentTime : 0);
      };
      label.ondragover = (e) => { e.preventDefault(); label.classList.add('drop-hover'); };
      label.ondragleave = () => label.classList.remove('drop-hover');
      label.ondrop = (e) => {
        e.preventDefault(); label.classList.remove('drop-hover');
        if (e.dataTransfer.files[0]) loadSampleIntoPad(ch, e.dataTransfer.files[0]);
      };
      row.appendChild(label);

      const ms = document.createElement('div'); ms.style.display='flex'; ms.style.gap='2px';
      const mBtn = document.createElement('button'); mBtn.className='mini-btn'+(d.mute?' muted':''); mBtn.textContent='M';
      mBtn.onclick=()=>{d.mute=!d.mute; mBtn.classList.toggle('muted');};
      const sBtn = document.createElement('button'); sBtn.className='mini-btn'+(d.solo?' soloed':''); sBtn.textContent='S';
      sBtn.onclick=()=>{d.solo=!d.solo; sBtn.classList.toggle('soloed');};
      ms.append(mBtn,sBtn); row.appendChild(ms);

      const vol = document.createElement('input'); vol.type='range'; vol.min=0; vol.max=1.2; vol.step=0.02; vol.value=d.vol;
      vol.oninput=()=>d.vol=parseFloat(vol.value); row.appendChild(vol);
      const tune = document.createElement('input'); tune.type='range'; tune.min=0.5; tune.max=1.8; tune.step=0.02; tune.value=d.tune;
      tune.oninput=()=>d.tune=parseFloat(tune.value); row.appendChild(tune);

      for (let s=0;s<16;s++) {
        const cell = document.createElement('div');
        cell.className = 'step' + (pat[ch][s]?' on':'');
        cell.dataset.step = s;
        cell.onclick = () => { pat[ch][s]=pat[ch][s]?0:1; cell.classList.toggle('on',!!pat[ch][s]); if(pat[ch][s]){initAudio();triggerDrum(ch,ctx.currentTime);} };
        row.appendChild(cell);
      }
      container.appendChild(row);
    });
  }

  function loadDrumPreset(name, bankIdx = currentDrumBank) {
    const p = Array.from({length:8},()=>Array(16).fill(0));
    if (name==='trap') { p[0]=[1,0,0,0,0,0,1,0,0,0,1,0,0,0,0,0]; p[1]=[0,0,0,0,1,0,0,0,0,0,0,0,1,0,0,0]; p[2]=[0,0,0,0,1,0,0,0,0,0,0,0,1,0,0,1]; p[3]=[1,1,1,1,1,1,1,1,1,1,0,1,1,1,1,1]; p[4]=[0,0,0,0,0,0,0,0,0,0,1,0,0,0,0,0]; }
    else if (name==='house') { p[0]=[1,0,0,0,1,0,0,0,1,0,0,0,1,0,0,0]; p[2]=[0,0,0,0,1,0,0,0,0,0,0,0,1,0,0,0]; p[3]=[1,0,1,0,1,0,1,0,1,0,1,0,1,0,1,0]; p[4]=[0,0,1,0,0,0,1,0,0,0,1,0,0,0,1,0]; }
    else if (name==='boombap') { p[0]=[1,0,0,0,0,0,0,1,0,0,1,0,0,0,0,0]; p[1]=[0,0,0,0,1,0,0,0,0,0,0,0,1,0,0,0]; p[3]=[1,0,1,0,1,0,1,0,1,0,1,0,1,0,1,1]; }
    else if (name==='dnb') { p[0]=[1,0,0,0,0,0,0,0,0,0,1,0,0,0,0,0]; p[1]=[0,0,0,0,1,0,0,0,0,0,0,0,1,0,0,0]; p[3]=[1,0,1,1,1,0,1,1,1,0,1,1,1,0,1,1]; }
    drumBanks[bankIdx] = p;
    if (bankIdx === currentDrumBank) renderDrumGrid();
  }

  // ================= SYNTH + POLYPHONIC PIANO ROLL =================
  const NOTE_NAMES = ['C','C#','D','D#','E','F','F#','G','G#','A','A#','B'];
  const synthState = { instrument:'epiano', octave:3, attack:0.01, decay:0.25, sustain:0.55, release:0.35, cutoff:4500, res:2.0 };
  const activeVoices = new Map();
  let prEnabled = true, currentPrBank = 0;
  // 4 banks x 16 steps of arrays of MIDI notes (Polyphonic!)
  let pianoBanks = Array.from({length:4}, () => Array.from({length:16}, () => []));

  function midiToFreq(m){ return 440 * Math.pow(2,(m-69)/12); }

  function noteOn(midiNote, velocity=0.8, schedTime=null, autoDur=null) {
    initAudio();
    const now = schedTime ?? ctx.currentTime;
    const key = autoDur ? `pr-${midiNote}-${now}` : `live-${midiNote}`;
    if (!autoDur && activeVoices.has(key)) noteOff(midiNote);

    const freq = midiToFreq(midiNote), inst = synthState.instrument;
    const filter = ctx.createBiquadFilter(); filter.type='lowpass';
    filter.frequency.setValueAtTime(synthState.cutoff, now); filter.Q.setValueAtTime(synthState.res, now);
    const env = ctx.createGain(); env.gain.setValueAtTime(0.0001, now);
    const oscs = [];
    let atk=synthState.attack, dec=synthState.decay, sus=synthState.sustain, rel=synthState.release;

    if (inst==='epiano') {
      const car=ctx.createOscillator(), mod=ctx.createOscillator(), mg=ctx.createGain();
      car.type='sine'; car.frequency.setValueAtTime(freq,now);
      mod.type='sine'; mod.frequency.setValueAtTime(freq*4,now);
      mg.gain.setValueAtTime(freq*1.3,now); mg.gain.exponentialRampToValueAtTime(0.01,now+0.35);
      mod.connect(mg); mg.connect(car.frequency); car.connect(filter); oscs.push(car,mod);
    } else if (inst==='supersaw') {
      [-14,0,14].forEach(d=>{const o=ctx.createOscillator();o.type='sawtooth';o.frequency.setValueAtTime(freq,now);o.detune.setValueAtTime(d,now);o.connect(filter);oscs.push(o);});
    } else if (inst==='sub808') {
      const o1=ctx.createOscillator(), o2=ctx.createOscillator(), g2=ctx.createGain();
      o1.type='sine'; o1.frequency.setValueAtTime(freq*0.5,now); o2.type='triangle'; o2.frequency.setValueAtTime(freq,now); g2.gain.value=0.25;
      o1.connect(filter); o2.connect(g2); g2.connect(filter); oscs.push(o1,o2);
    } else if (inst==='strings') {
      atk=Math.max(atk,0.22); rel=Math.max(rel,0.65);
      [-10,10].forEach(d=>{const o=ctx.createOscillator();o.type='sawtooth';o.frequency.setValueAtTime(freq,now);o.detune.setValueAtTime(d,now);o.connect(filter);oscs.push(o);});
    } else if (inst==='organ') {
      [1,2,3,4].forEach((m,i)=>{const o=ctx.createOscillator(),og=ctx.createGain();o.type='sine';o.frequency.setValueAtTime(freq*m,now);og.gain.value=[.45,.3,.15,.1][i];o.connect(og);og.connect(filter);oscs.push(o);});
    } else if (inst==='pluck') {
      const o=ctx.createOscillator(); o.type='sawtooth'; o.frequency.setValueAtTime(freq,now);
      filter.frequency.setValueAtTime(Math.min(14000,synthState.cutoff*2.5),now); filter.frequency.exponentialRampToValueAtTime(Math.max(150,synthState.cutoff*0.2),now+0.18);
      o.connect(filter); oscs.push(o);
    } else if (inst==='acid') {
      const o=ctx.createOscillator(); o.type='sawtooth'; o.frequency.setValueAtTime(freq,now);
      filter.Q.setValueAtTime(Math.max(synthState.res,11),now); filter.frequency.setValueAtTime(Math.min(12000,synthState.cutoff*2.2),now); filter.frequency.exponentialRampToValueAtTime(180,now+0.16);
      o.connect(filter); oscs.push(o);
    } else {
      atk=Math.max(atk,0.3); rel=Math.max(rel,0.9);
      [-18,0,18].forEach((d,i)=>{const o=ctx.createOscillator();o.type=i===1?'triangle':'sawtooth';o.frequency.setValueAtTime(freq*(i===1?2:1),now);o.detune.setValueAtTime(d,now);o.connect(filter);oscs.push(o);});
    }

    const peak = 0.22 * velocity;
    env.gain.linearRampToValueAtTime(peak, now + atk);
    env.gain.exponentialRampToValueAtTime(Math.max(0.001, peak*sus), now + atk + dec);
    filter.connect(env); env.connect(synthBus);
    oscs.forEach(o => o.start(now));

    if (autoDur) {
      const stopT = now + autoDur;
      env.gain.setValueAtTime(Math.max(0.001, peak*sus), stopT);
      env.gain.exponentialRampToValueAtTime(0.0001, stopT + Math.min(rel, 0.35));
      oscs.forEach(o => o.stop(stopT + Math.min(rel, 0.35) + 0.02));
    } else {
      activeVoices.set(key, { oscs, env, rel });
      const el = document.querySelector(`.keyboard [data-midi="${midiNote}"]`); if(el) el.classList.add('active');
    }
  }

  function noteOff(midiNote) {
    const v = activeVoices.get(`live-${midiNote}`); if (!v || !ctx) return;
    const now = ctx.currentTime;
    v.env.gain.cancelScheduledValues(now);
    v.env.gain.setValueAtTime(Math.max(0.0001, v.env.gain.value), now);
    v.env.gain.exponentialRampToValueAtTime(0.0001, now + v.rel);
    v.oscs.forEach(o => { try { o.stop(now + v.rel + 0.02); } catch {} });
    activeVoices.delete(`live-${midiNote}`);
    const el = document.querySelector(`.keyboard [data-midi="${midiNote}"]`); if(el) el.classList.remove('active');
  }

  function renderPianoRoll() {
    const pr = document.getElementById('pianoRoll'); pr.innerHTML = '';
    const bank = pianoBanks[currentPrBank];
    for (let m = 71; m >= 48; m--) { // B4 down to C3
      const row = document.createElement('div'); row.className = 'pr-row';
      const name = NOTE_NAMES[m % 12] + (Math.floor(m / 12) - 1);
      const lbl = document.createElement('div');
      lbl.className = 'pr-note' + (name.includes('#') ? ' black' : '');
      lbl.textContent = name;
      lbl.onmousedown = () => noteOn(m, 0.75, null, 0.25);
      row.appendChild(lbl);
      for (let s = 0; s < 16; s++) {
        const cell = document.createElement('div');
        cell.className = 'pr-cell' + (bank[s].includes(m) ? ' on' : '');
        cell.dataset.pstep = s;
        cell.onclick = () => {
          const idx = bank[s].indexOf(m);
          if (idx >= 0) bank[s].splice(idx, 1);
          else { bank[s].push(m); noteOn(m, 0.75, null, 0.22); }
          cell.classList.toggle('on', idx < 0);
        };
        row.appendChild(cell);
      }
      pr.appendChild(row);
    }
  }

  function loadDemoChords(bankIdx = currentPrBank) {
    const b = Array.from({length:16}, () => []);
    if (bankIdx % 2 === 0) {
      b[0]=[48,55,60,63]; b[4]=[48,60]; b[6]=[67]; b[8]=[53,60,65,68]; b[12]=[55,62,67,70];
    } else {
      b[0]=[51,58,63,67]; b[4]=[65]; b[8]=[56,63,68,72]; b[12]=[55,62,67]; b[14]=[70];
    }
    pianoBanks[bankIdx] = b;
    if (bankIdx === currentPrBank) renderPianoRoll();
  }

  function renderKeyboard() {
    const kb = document.getElementById('pianoKeyboard'); kb.innerHTML = '';
    const start = (synthState.octave + 1) * 12;
    const hints = ['A','W','S','E','D','F','T','G','Y','H','U','J','K','O','L','P'];
    for (let i=0;i<24;i++) {
      const m = start + i, n = NOTE_NAMES[m % 12];
      const el = document.createElement('div');
      el.className = n.includes('#') ? 'key-black' : 'key-white';
      el.dataset.midi = m; el.textContent = i < hints.length ? hints[i] : n;
      el.onmousedown = (e)=>{e.preventDefault(); noteOn(m);};
      el.onmouseup = ()=>noteOff(m); el.onmouseleave = ()=>noteOff(m);
      kb.appendChild(el);
    }
    document.getElementById('octDisplay').textContent = `C${synthState.octave}`;
  }

  // ================= 16-BAR DRAG-AND-DROP SONG ARRANGER =================
  let songMode = false, songBarIdx = 0;
  let selectedClip = { type: 'drum', val: 0 };
  // Timeline starts EMPTY (-1 = empty for drum/piano, 0 = muted for loop).
  // The filled arrangement now lives in DEMO_SONG_TRACKS (js/project.js)
  // and is only loaded by the "Demo Arrangement" button.
  let songTracks = createEmptySongTracks();
  const BANK_L = ['A','B','C','D'];

  function renderTimeline() {
    const g = document.getElementById('timelineGrid'); g.innerHTML = '';
    g.appendChild(Object.assign(document.createElement('div'), { className:'tl-head', textContent:'TRACK \\ BAR' }));
    for (let b=0;b<16;b++) {
      const h = document.createElement('div'); h.className='tl-head'; h.dataset.bar=b; h.textContent='B'+(b+1);
      g.appendChild(h);
    }
    const defs = [
      { key:'drum',  label:'🥁 DRUMS',      color:'#00e5ff' },
      { key:'piano', label:'🎹 PIANO ROLL', color:'#a855f7' },
      { key:'loop',  label:'🔁 LOOPER BUS', color:'#00e676' }
    ];
    defs.forEach(tr => {
      const lbl = document.createElement('div'); lbl.className='tl-label'; lbl.style.borderLeftColor=tr.color; lbl.textContent=tr.label;
      g.appendChild(lbl);
      for (let b=0;b<16;b++) {
        const cell = document.createElement('div');
        cell.className = 'tl-cell'; cell.dataset.bar = b;
        const v = songTracks[tr.key][b];
        if (tr.key==='drum' && v>=0) { cell.classList.add('has-drum'); cell.textContent='DRM '+BANK_L[v]; }
        if (tr.key==='piano' && v>=0) { cell.classList.add('has-piano'); cell.textContent='PR '+BANK_L[v]; }
        if (tr.key==='loop' && v>0) { cell.classList.add('has-loop'); cell.textContent='LOOP'; }

        const applyClip = (clip) => {
          if (clip.type==='erase') songTracks[tr.key][b] = tr.key==='loop' ? 0 : -1;
          else if (clip.type===tr.key) songTracks[tr.key][b] = clip.val;
          renderTimeline();
        };
        cell.onclick = () => {
          if (selectedClip.type === tr.key || selectedClip.type === 'erase') applyClip(selectedClip);
          else if (tr.key==='loop') { songTracks.loop[b] = songTracks.loop[b]?0:1; renderTimeline(); }
          else { songTracks[tr.key][b] = songTracks[tr.key][b]>=3 ? -1 : songTracks[tr.key][b]+1; renderTimeline(); }
        };
        cell.ondragover = (e) => { e.preventDefault(); cell.classList.add('drag-over'); };
        cell.ondragleave = () => cell.classList.remove('drag-over');
        cell.ondrop = (e) => {
          e.preventDefault(); cell.classList.remove('drag-over');
          try { applyClip(JSON.parse(e.dataTransfer.getData('text/plain'))); } catch {}
        };
        g.appendChild(cell);
      }
    });
  }

  document.querySelectorAll('.clip-chip').forEach(chip => {
    chip.onclick = () => {
      document.querySelectorAll('.clip-chip').forEach(c=>c.classList.remove('selected'));
      chip.classList.add('selected');
      selectedClip = { type: chip.dataset.type, val: parseInt(chip.dataset.val,10) };
    };
    chip.ondragstart = (e) => {
      e.dataTransfer.setData('text/plain', JSON.stringify({ type: chip.dataset.type, val: parseInt(chip.dataset.val,10) }));
    };
  });

  // ================= 4-DECK LOOPER =================
  const decks = Array.from({length:4}, (_,i) => ({ id:i, state:'empty', buffer:null, source:null, gainNode:null, vol:0.9, speed:1, reversed:false, recL:[], recR:[], targetSamples:0, collected:0 }));
  let looperCapNode=null, activeRecDeck=null;

  function setupLooperCaptureNode() {
    looperCapNode = ctx.createScriptProcessor(2048, 2, 2);
    internalTap.connect(looperCapNode); looperCapNode.connect(ctx.destination);
    looperCapNode.onaudioprocess = (e) => {
      if (!activeRecDeck || activeRecDeck.state !== 'recording') return;
      const L = e.inputBuffer.getChannelData(0), R = e.inputBuffer.getChannelData(1);
      activeRecDeck.recL.push(new Float32Array(L)); activeRecDeck.recR.push(new Float32Array(R));
      activeRecDeck.collected += L.length;
      const bar = document.getElementById(`lprog-${activeRecDeck.id}`);
      if (bar) bar.style.width = Math.min(100,(activeRecDeck.collected/activeRecDeck.targetSamples)*100)+'%';
      if (activeRecDeck.collected >= activeRecDeck.targetSamples) finishLoopRec(activeRecDeck);
    };
  }
  function routeLooperInput() {
    if (!ctx || !looperCapNode) return;
    try { internalTap.disconnect(looperCapNode); } catch {}
    if (micStreamNode) { try { micStreamNode.disconnect(looperCapNode); } catch {} }
    if (document.getElementById('looperSource').value==='mic' && micStreamNode) micStreamNode.connect(looperCapNode);
    else internalTap.connect(looperCapNode);
  }
  function startLoopRec(d) {
    initAudio(); routeLooperInput();
    const bars = parseInt(document.getElementById('looperBars').value,10);
    d.targetSamples = Math.floor((60/bpm)*4*bars*ctx.sampleRate);
    d.collected=0; d.recL=[]; d.recR=[]; d.state='recording'; activeRecDeck=d; updateDeckUI(d);
  }
  function finishLoopRec(d) {
    activeRecDeck = null;
    const buf = ctx.createBuffer(2, d.targetSamples, ctx.sampleRate);
    const oL=buf.getChannelData(0), oR=buf.getChannelData(1); let off=0;
    for (let i=0;i<d.recL.length&&off<d.targetSamples;i++) {
      const len = Math.min(d.recL[i].length, d.targetSamples-off);
      oL.set(d.recL[i].subarray(0,len), off); oR.set(d.recR[i].subarray(0,len), off); off+=len;
    }
    d.buffer=buf; d.reversed=false; drawLoopWave(d); playLoopDeck(d);
  }
  function playLoopDeck(d) {
    if (!d.buffer) return; stopLoopDeck(d);
    const s = ctx.createBufferSource(); s.buffer=d.buffer; s.loop=true; s.playbackRate.value=d.speed;
    const g = ctx.createGain(); g.gain.value=d.vol; s.connect(g); g.connect(looperBus); s.start(ctx.currentTime);
    d.source=s; d.gainNode=g; d.state='playing'; updateDeckUI(d);
  }
  function stopLoopDeck(d) { if(d.source){try{d.source.stop();}catch{} d.source=null;} if(d.buffer)d.state='stopped'; updateDeckUI(d); }
  function drawLoopWave(d) {
    const cvs = document.getElementById(`lwave-${d.id}`); if (!cvs) return;
    const c = cvs.getContext('2d'); c.fillStyle='#070a10'; c.fillRect(0,0,cvs.width,cvs.height);
    if (!d.buffer) return;
    const data=d.buffer.getChannelData(0), step=Math.ceil(data.length/cvs.width), mid=cvs.height/2;
    c.strokeStyle = d.reversed ? '#a855f7' : '#00e5ff'; c.beginPath();
    for (let x=0;x<cvs.width;x++) {
      let mn=1, mx=-1; for(let j=0;j<step;j++){const v=data[x*step+j]||0; if(v<mn)mn=v; if(v>mx)mx=v;}
      c.moveTo(x, mid+mn*mid); c.lineTo(x, mid+mx*mid);
    }
    c.stroke();
  }
  function updateDeckUI(d) {
    document.getElementById(`deck-${d.id}`).className = 'loop-deck ' + d.state;
    document.getElementById(`lstat-${d.id}`).textContent = d.state.toUpperCase();
    document.getElementById(`lrec-${d.id}`).classList.toggle('rec-active', d.state==='recording');
    const pb = document.getElementById(`lplay-${d.id}`);
    pb.classList.toggle('green-active', d.state==='playing');
    pb.textContent = d.state==='playing' ? '❚❚ MUTE' : '▶ PLAY';
  }
  function renderLooperUI() {
    const g = document.getElementById('looperGrid'); g.innerHTML='';
    decks.forEach(d => {
      const el = document.createElement('div'); el.className='loop-deck'; el.id=`deck-${d.id}`;
      el.innerHTML = `<div style="display:flex;justify-content:space-between"><strong style="color:var(--cyan);font-size:12px">DECK ${d.id+1}</strong><span id="lstat-${d.id}" style="font-size:10px;color:var(--muted)">EMPTY</span></div>
      <canvas class="loop-wave" id="lwave-${d.id}" width="300" height="68"></canvas>
      <div class="progress-bar"><div class="progress-fill" id="lprog-${d.id}"></div></div>
      <div style="display:flex;gap:4px;flex-wrap:wrap">
        <button class="btn" id="lrec-${d.id}">● REC</button><button class="btn" id="lplay-${d.id}">▶ PLAY</button>
        <button class="btn" id="lrev-${d.id}">⇄ REV</button>
        <select id="lspd-${d.id}"><option value="0.5">0.5x</option><option value="1" selected>1x</option><option value="2">2x</option></select>
        <button class="btn" id="lclr-${d.id}">✖</button>
      </div>
      <input type="range" id="lvol-${d.id}" min="0" max="1.2" step="0.02" value="0.9">`;
      g.appendChild(el);
      document.getElementById(`lrec-${d.id}`).onclick=()=>{initAudio(); if(d.state==='recording')finishLoopRec(d); else if(isPlaying){d.state='armed';updateDeckUI(d);} else startLoopRec(d);};
      document.getElementById(`lplay-${d.id}`).onclick=()=>{if(d.state==='playing')stopLoopDeck(d); else if(d.buffer)playLoopDeck(d);};
      document.getElementById(`lrev-${d.id}`).onclick=()=>{if(!d.buffer)return; for(let c=0;c<d.buffer.numberOfChannels;c++)d.buffer.getChannelData(c).reverse(); d.reversed=!d.reversed; drawLoopWave(d);};
      document.getElementById(`lspd-${d.id}`).onchange=(e)=>{d.speed=parseFloat(e.target.value); if(d.source)d.source.playbackRate.value=d.speed;};
      document.getElementById(`lclr-${d.id}`).onclick=()=>{stopLoopDeck(d); d.buffer=null; d.state='empty'; document.getElementById(`lprog-${d.id}`).style.width='0%'; drawLoopWave(d); updateDeckUI(d);};
      document.getElementById(`lvol-${d.id}`).oninput=(e)=>{d.vol=parseFloat(e.target.value); if(d.gainNode)d.gainNode.gain.value=d.vol;};
    });
  }

  // ================= MASTER SCHEDULER =================
  let isPlaying=false, bpm=124, swing=0, metroOn=false, currentStep=0, currentBar=1, nextNoteTime=0, timerId=null;

  function scheduler() {
    while (nextNoteTime < ctx.currentTime + 0.1) {
      const step = currentStep, stepDur = 60/bpm/4;
      const t = nextNoteTime + ((step%2===1)?stepDur*swing:0);
      const bar16 = (currentBar - 1) % 16;

      if (step === 0) {
        decks.forEach(d => { if (d.state==='armed') startLoopRec(d); });
        if (songMode && looperBus) {
          const targetVol = songTracks.loop[bar16] ? parseFloat(document.getElementById('busLoop').value) : 0;
          looperBus.gain.setTargetAtTime(targetVol, t, 0.01);
        }
      }

      // Active Drum Bank (Pattern mode vs Song Timeline mode)
      const dBankIdx = songMode ? songTracks.drum[bar16] : currentDrumBank;
      if (dBankIdx >= 0) {
        const pat = drumBanks[dBankIdx];
        for (let ch=0;ch<8;ch++) if (pat[ch][step]) triggerDrum(ch, t);
      }

      // Active Piano Roll Bank
      const pBankIdx = songMode ? songTracks.piano[bar16] : currentPrBank;
      if (prEnabled && pBankIdx >= 0) {
        const notes = pianoBanks[pBankIdx][step];
        notes.forEach(m => noteOn(m, 0.72, t, stepDur * 1.4));
      }

      if (metroOn && step % 4 === 0) {
        const o=ctx.createOscillator(), g=ctx.createGain();
        o.frequency.value = step===0?1500:950; g.gain.setValueAtTime(0.2,t); g.gain.exponentialRampToValueAtTime(0.001,t+0.04);
        o.connect(g); g.connect(ctx.destination); o.start(t); o.stop(t+0.05);
      }

      const uiS=step, uiB=currentBar, uiBar16=bar16;
      setTimeout(() => {
        document.querySelectorAll('.step.playing,.pr-cell.playing').forEach(e=>e.classList.remove('playing'));
        document.querySelectorAll(`.step[data-step="${uiS}"],.pr-cell[data-pstep="${uiS}"]`).forEach(e=>e.classList.add('playing'));
        document.querySelectorAll('.cur-bar').forEach(e=>e.classList.remove('cur-bar'));
        if (songMode) document.querySelectorAll(`[data-bar="${uiBar16}"]`).forEach(e=>e.classList.add('cur-bar'));
        document.getElementById('barCounter').textContent = `${String(uiB).padStart(2,'0')}:${String(Math.floor(uiS/4)+1).padStart(2,'0')}`;
      }, Math.max(0, (t - ctx.currentTime)*1000));

      nextNoteTime += stepDur;
      currentStep = (currentStep + 1) % 16;
      if (currentStep === 0) currentBar = songMode ? ((currentBar % 16) + 1) : (currentBar + 1);
    }
  }

  function togglePlay() {
    initAudio();
    if (isPlaying) { stopTransport(); return; }
    isPlaying=true; currentStep=0; currentBar=1; nextNoteTime=ctx.currentTime+0.04;
    timerId = setInterval(scheduler, 25);
    document.getElementById('btnPlay').classList.add('active'); document.getElementById('btnPlay').textContent='❚❚ PAUSE';
  }
  function stopTransport() {
    isPlaying=false; clearInterval(timerId);
    document.getElementById('btnPlay').classList.remove('active'); document.getElementById('btnPlay').textContent='▶ PLAY';
    document.querySelectorAll('.playing,.cur-bar').forEach(e=>e.classList.remove('playing','cur-bar'));
  }

  // ================= WAV EXPORT & SPECTRUM =================
  function exportWAV(cL, cR, sr) {
    const tot = cL.reduce((a,b)=>a+b.length,0), buf = new ArrayBuffer(44+tot*4), v = new DataView(buf);
    const ws = (o,s)=>{for(let i=0;i<s.length;i++)v.setUint8(o+i,s.charCodeAt(i));};
    ws(0,'RIFF'); v.setUint32(4,36+tot*4,true); ws(8,'WAVE'); ws(12,'fmt '); v.setUint32(16,16,true);
    v.setUint16(20,1,true); v.setUint16(22,2,true); v.setUint32(24,sr,true); v.setUint32(28,sr*4,true);
    v.setUint16(32,4,true); v.setUint16(34,16,true); ws(36,'data'); v.setUint32(40,tot*4,true);
    let o=44;
    for(let i=0;i<cL.length;i++) for(let j=0;j<cL[i].length;j++) {
      const l=Math.max(-1,Math.min(1,cL[i][j])), r=Math.max(-1,Math.min(1,cR[i][j]));
      v.setInt16(o,l<0?l*0x8000:l*0x7FFF,true); o+=2; v.setInt16(o,r<0?r*0x8000:r*0x7FFF,true); o+=2;
    }
    const a=document.createElement('a'); a.href=URL.createObjectURL(new Blob([buf],{type:'audio/wav'}));
    a.download=`WhyteNoise-X-${Date.now()}.wav`; a.click();
  }
  function startSpectrum() {
    const cvs=document.getElementById('spectrum'), c=cvs.getContext('2d'), d=new Uint8Array(analyser.frequencyBinCount);
    (function loop(){
      requestAnimationFrame(loop); analyser.getByteFrequencyData(d);
      c.fillStyle='#05080d'; c.fillRect(0,0,cvs.width,cvs.height);
      const bw=cvs.width/34;
      for(let i=0;i<34;i++){const v=d[i*2]/255,h=v*cvs.height; c.fillStyle=v>.85?'#ff2e55':v>.55?'#ff9f1c':'#00e5ff'; c.fillRect(i*bw,cvs.height-h,bw-1,h);}
    })();
  }

  // MIDI
  if (navigator.requestMIDIAccess) {
    navigator.requestMIDIAccess().then(midi => {
      const bind=()=>{let n=0; midi.inputs.forEach(inp=>{n++; inp.onmidimessage=(m)=>{const[c,nt,v]=m.data; if(c===144&&v>0)noteOn(nt,v/127); else if(c===128||(c===144&&v===0))noteOff(nt);};});
      const b=document.getElementById('midiStatus'); b.textContent=n?`MIDI: ${n} Connected`:'MIDI: Standby'; b.classList.toggle('connected',n>0);};
      bind(); midi.onstatechange=bind;
    }).catch(()=>{});
  }

  // ================= UI WIRING =================
  document.querySelectorAll('.tab').forEach(t=>t.onclick=()=>{
    document.querySelectorAll('.tab,.panel').forEach(x=>x.classList.remove('active'));
    t.classList.add('active'); document.getElementById('panel-'+t.dataset.tab).classList.add('active');
  });
  document.getElementById('btnPlay').onclick = togglePlay;
  document.getElementById('btnStop').onclick = stopTransport;
  document.getElementById('btnMode').onclick = (e) => {
    songMode = !songMode;
    e.target.textContent = songMode ? 'MODE: SONG' : 'MODE: PAT';
    e.target.classList.toggle('amber-active', songMode);
    e.target.classList.toggle('active', !songMode);
  };
  document.getElementById('btnMetro').onclick = (e)=>{metroOn=!metroOn; e.target.classList.toggle('active',metroOn);};
  document.getElementById('bpmInput').oninput = (e)=>bpm=Math.max(40,Math.min(240,parseInt(e.target.value)||124));
  document.getElementById('swingInput').oninput = (e)=>swing=parseFloat(e.target.value);
  let lastTap=0;
  document.getElementById('btnTap').onclick=()=>{const n=performance.now(); if(lastTap&&n-lastTap<2000){bpm=Math.max(40,Math.min(240,Math.round(60000/(n-lastTap))));document.getElementById('bpmInput').value=bpm;} lastTap=n;};
  document.getElementById('btnWavRec').onclick=(e)=>{
    initAudio();
    if(!wavRecording){wavChunksL=[];wavChunksR=[];wavRecording=true;e.target.classList.add('rec-active');e.target.textContent='■ SAVE WAV';}
    else{wavRecording=false;e.target.classList.remove('rec-active');e.target.textContent='● REC WAV';exportWAV(wavChunksL,wavChunksR,ctx.sampleRate);}
  };

  // Arranger & Piano Roll buttons
  document.getElementById('btnLoadDemoSong').onclick=()=>{songTracks=cloneSongTracks(DEMO_SONG_TRACKS); renderTimeline();};
  document.getElementById('btnClearSong').onclick=()=>{songTracks=createEmptySongTracks(); renderTimeline();};
  document.querySelectorAll('.pr-bank-btn').forEach(b=>b.onclick=()=>{document.querySelectorAll('.pr-bank-btn').forEach(x=>x.classList.remove('active')); b.classList.add('active'); currentPrBank=parseInt(b.dataset.pbank,10); renderPianoRoll();});
  document.getElementById('btnPrEnable').onclick=(e)=>{prEnabled=!prEnabled; e.target.classList.toggle('active',prEnabled); e.target.textContent=prEnabled?'PIANO ROLL: ON':'PIANO ROLL: OFF';};
  document.getElementById('btnPrChords').onclick=()=>loadDemoChords(currentPrBank);
  document.getElementById('btnPrClear').onclick=()=>{pianoBanks[currentPrBank]=Array.from({length:16},()=>[]); renderPianoRoll();};

  // Drum controls & Sample picker
  document.querySelectorAll('.bank-btn').forEach(b=>b.onclick=()=>{document.querySelectorAll('.bank-btn').forEach(x=>x.classList.remove('active')); b.classList.add('active'); currentDrumBank=parseInt(b.dataset.bank,10); renderDrumGrid();});
  document.getElementById('drumPreset').onchange=(e)=>{if(e.target.value)loadDrumPreset(e.target.value); e.target.value='';};
  document.getElementById('btnDrumClear').onclick=()=>{drumBanks[currentDrumBank]=Array.from({length:8},()=>Array(16).fill(0)); renderDrumGrid();};
  document.getElementById('btnDrumRand').onclick=()=>{drumBanks[currentDrumBank]=DRUMS.map((_,ch)=>Array.from({length:16},()=>Math.random()<(ch===3?0.55:0.22)?1:0)); renderDrumGrid();};
  document.getElementById('sampleFileInput').onchange=(e)=>{if(e.target.files[0])loadSampleIntoPad(pendingSamplePad,e.target.files[0]); e.target.value='';};

  // Vocal Auto-Tune & Mic controls
  document.getElementById('btnVocalStart').onclick = initVocalMic;
  document.getElementById('btnEnableMic').onclick = async()=>{if(await initVocalMic()){document.getElementById('looperSource').value='mic'; routeLooperInput();}};
  document.getElementById('looperSource').onchange = routeLooperInput;
  document.getElementById('btnVocalMon').onclick=(e)=>{
    initAudio(); vocalMonitor=!vocalMonitor;
    vocalMonGain.gain.value = vocalMonitor ? 1.0 : 0.0;
    e.target.classList.toggle('amber-active', vocalMonitor);
    e.target.textContent = vocalMonitor ? '🎧 MONITOR: ON' : '🎧 MONITOR: OFF (Use Headphones)';
  };
  document.getElementById('btnAutoTuneOn').onclick=(e)=>{atEnabled=!atEnabled; e.target.classList.toggle('active',atEnabled); e.target.textContent=atEnabled?'AUTO-TUNE: ON':'AUTO-TUNE: OFF';};
  document.getElementById('atRoot').onchange=(e)=>atRoot=parseInt(e.target.value,10);
  document.getElementById('atScale').onchange=(e)=>atScale=e.target.value;

  const bindR = (id,lbl,suf,fn)=>document.getElementById(id).oninput=(e)=>{const v=parseFloat(e.target.value); document.getElementById(lbl).textContent=fn(v)+suf;};
  bindR('atStrength','valAtStr','%',v=>{atStrength=v;return Math.round(v*100);});
  bindR('atSemi','valAtSemi',' st',v=>{atSemi=v;return v;});
  bindR('atFormant','valAtFormant','%',v=>{atFormant=v;updateFormantFilters();return v;});
  bindR('vocalGain','valVocalGain','%',v=>{if(vocalBus)vocalBus.gain.value=v;return Math.round(v*100);});

  // Synth & FX controls
  document.getElementById('instrumentSelect').onchange=(e)=>synthState.instrument=e.target.value;
  document.getElementById('octDown').onclick=()=>{synthState.octave=Math.max(1,synthState.octave-1); renderKeyboard();};
  document.getElementById('octUp').onclick=()=>{synthState.octave=Math.min(6,synthState.octave+1); renderKeyboard();};
  bindR('synthAtk','valAtk','s',v=>{synthState.attack=v;return v.toFixed(2);});
  bindR('synthDec','valDec','s',v=>{synthState.decay=v;return v.toFixed(2);});
  bindR('synthSus','valSus','',v=>{synthState.sustain=v;return v.toFixed(2);});
  bindR('synthRel','valRel','s',v=>{synthState.release=v;return v.toFixed(2);});
  bindR('synthCut','valCut',' Hz',v=>{synthState.cutoff=v;return Math.round(v);});
  bindR('synthRes','valRes','',v=>{synthState.res=v;return v.toFixed(1);});

  bindR('busDrum','valBusDrum','%',v=>{if(drumBus)drumBus.gain.value=v;return Math.round(v*100);});
  bindR('busSynth','valBusSynth','%',v=>{if(synthBus)synthBus.gain.value=v;return Math.round(v*100);});
  bindR('busLoop','valBusLoop','%',v=>{if(looperBus)looperBus.gain.value=v;return Math.round(v*100);});
  bindR('busMaster','valBusMaster','%',v=>{if(masterGain)masterGain.gain.value=v;return Math.round(v*100);});
  bindR('eqLow','valEqLow',' dB',v=>{if(eqLow)eqLow.gain.value=v;return v;});
  bindR('eqMid','valEqMid',' dB',v=>{if(eqMid)eqMid.gain.value=v;return v;});
  bindR('eqHigh','valEqHigh',' dB',v=>{if(eqHigh)eqHigh.gain.value=v;return v;});
  bindR('distDrive','valDistDrive','%',v=>{if(distShaper)distShaper.curve=makeDistCurve(v);return v;});
  bindR('distMix','valDistMix','%',v=>{if(distWet){distWet.gain.value=v;distDry.gain.value=1-v*0.5;}return Math.round(v*100);});
  bindR('chorRate','valChorRate',' Hz',v=>{if(chorLfo)chorLfo.frequency.value=v;return v.toFixed(1);});
  bindR('chorMix','valChorMix','%',v=>{if(chorWet)chorWet.gain.value=v;return Math.round(v*100);});
  bindR('delTime','valDelTime',' ms',v=>{if(delNode)delNode.delayTime.value=v;return Math.round(v*1000);});
  bindR('delFb','valDelFb','%',v=>{if(delFb)delFb.gain.value=v;return Math.round(v*100);});
  bindR('delMix','valDelMix','%',v=>{if(delWet)delWet.gain.value=v;return Math.round(v*100);});
  bindR('revSize','valRevSize',' s',v=>{if(revNode)revNode.buffer=createReverbIR(v,2.5);return v.toFixed(1);});
  bindR('revMix','valRevMix','%',v=>{if(revWet)revWet.gain.value=v;return Math.round(v*100);});
  bindR('compThresh','valCompThresh',' dB',v=>{if(compressor)compressor.threshold.value=v;return v;});
  bindR('compRatio','valCompRatio',':1',v=>{if(compressor)compressor.ratio.value=v;return v;});

  // PC Keyboard
  const KMAP={a:0,w:1,s:2,e:3,d:4,f:5,t:6,g:7,y:8,h:9,u:10,j:11,k:12,o:13,l:14,p:15};
  window.addEventListener('keydown',(e)=>{if(e.repeat||e.target.tagName==='INPUT'||e.target.tagName==='SELECT')return; if(e.code==='Space'){e.preventDefault();togglePlay();return;} const s=KMAP[e.key.toLowerCase()]; if(s!==undefined)noteOn((synthState.octave+1)*12+s);});
  window.addEventListener('keyup',(e)=>{const s=KMAP[e.key.toLowerCase()]; if(s!==undefined)noteOff((synthState.octave+1)*12+s);});

  // Reflect a loaded project's synth state in the Instruments tab.
  // (The bindR handlers above only push slider -> synthState, never the
  // other way, so a loaded project needs this explicit sync.)
  function syncSynthUI() {
    document.getElementById('instrumentSelect').value = synthState.instrument;
    const set = (id, lbl, val, fmt) => {
      document.getElementById(id).value = val;
      document.getElementById(lbl).textContent = fmt(val);
    };
    set('synthAtk', 'valAtk', synthState.attack, v => v.toFixed(2) + 's');
    set('synthDec', 'valDec', synthState.decay, v => v.toFixed(2) + 's');
    set('synthSus', 'valSus', synthState.sustain, v => v.toFixed(2));
    set('synthRel', 'valRel', synthState.release, v => v.toFixed(2) + 's');
    set('synthCut', 'valCut', synthState.cutoff, v => Math.round(v) + ' Hz');
    set('synthRes', 'valRes', synthState.res, v => v.toFixed(1));
  }

  // Version badge in the transport bar. window['whytenoise-x'] is exposed by the
  // preload script in Electron; in a plain browser it is absent and the
  // v2.1.0 text baked into index.html simply stays.
  if (window['whytenoise-x']) {
    document.getElementById('appVersion').textContent = 'v' + window['whytenoise-x'].version;
  }

  // ================= SAVE / LOAD PROJECT =================
  // Files are written with serializeProject() and read back through
  // migrateProject() (both in js/project.js), so legacy v1 files
  // (melodySteps, no pianoBanks/songTracks) load with their melody
  // intact in Piano Bank A, and swing + synth settings are restored
  // too — v1.0 silently dropped both of those on load.
  document.getElementById('btnSaveProj').onclick=()=>{
    const a=document.createElement('a');
    a.href=URL.createObjectURL(new Blob([JSON.stringify(serializeProject({bpm,swing,drumBanks,pianoBanks,songTracks,synthState}),null,2)],{type:'application/json'}));
    a.download='WhyteNoise-X-Project.json'; a.click();
  };
  document.getElementById('btnLoadProj').onclick=()=>document.getElementById('loadFileInput').click();
  document.getElementById('loadFileInput').onchange=(e)=>{
    const f=e.target.files[0]; if(!f)return;
    f.text().then(t=>{
      try {
        const p=migrateProject(JSON.parse(t));
        bpm=p.bpm; swing=p.swing;
        document.getElementById('bpmInput').value=bpm;
        document.getElementById('swingInput').value=swing;
        drumBanks=p.drumBanks; pianoBanks=p.pianoBanks; songTracks=p.songTracks;
        Object.assign(synthState,p.synthState);
        syncSynthUI();
        renderDrumGrid(); renderPianoRoll(); renderTimeline(); renderKeyboard();
      } catch (err) { alert('Could not load that project file: ' + err.message); }
    }).catch(()=>alert('Could not read that project file.'));
    e.target.value=''; // allow picking the same file again
  };

  // Boot Defaults
  loadDrumPreset('trap', 0);
  loadDrumPreset('house', 1);
  loadDemoChords(0);
  loadDemoChords(1);
  renderTimeline();
  renderPianoRoll();
  renderDrumGrid();
  renderLooperUI();
  renderKeyboard();
})();
