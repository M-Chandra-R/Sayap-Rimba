// Fully procedural jungle soundscape (no audio files): wind, birds, insects, water, flaps.
export class AudioEngine {
  constructor() {
    this.ctx = null;
    this.enabled = true;
  }

  start() {
    if (this.ctx) {
      this.ctx.resume();
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = (this.ctx = new AC());
    this.master = ctx.createGain();
    this.master.gain.value = this.enabled ? 0.8 : 0;
    this.master.connect(ctx.destination);

    const len = ctx.sampleRate * 2;
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    let b = 0;
    for (let i = 0; i < len; i++) {
      // gently pinked noise
      const w = Math.random() * 2 - 1;
      b = 0.97 * b + 0.03 * w;
      d[i] = w * 0.6 + b * 2.5;
    }
    this.noise = buf;

    // wind rush, driven by speed
    this.wind = this.loop(this.filter('bandpass', 500, 0.7), 0);
    // insect bed
    this.insects = this.loop(this.filter('bandpass', 5200, 6), 0.025);
    this.insectLfo = ctx.createOscillator();
    this.insectLfo.frequency.value = 0.25;
    const lfoGain = ctx.createGain();
    lfoGain.gain.value = 0.015;
    this.insectLfo.connect(lfoGain).connect(this.insects.gain.gain);
    this.insectLfo.start();
    // waterfall roar
    this.water = this.loop(this.filter('lowpass', 900, 0.5), 0);
    // jetpack: hiss + low rumble, silent until boosting
    this.jetHiss = this.loop(this.filter('bandpass', 900, 0.6), 0);
    this.jetRumble = this.loop(this.filter('lowpass', 180, 0.8), 0);
    this.jetLevel = 0;
    // storm event: rain hiss + howling gale
    this.rain = this.loop(this.filter('highpass', 1600, 0.4), 0);
    this.gale = this.loop(this.filter('bandpass', 280, 1.4), 0);
    this.storm = 0;
    // tsunami: deep rumbling roar that swells as the wave gets close
    this.roar = this.loop(this.filter('lowpass', 260, 0.9), 0);
    this.surf = this.loop(this.filter('bandpass', 900, 0.5), 0);
    this.roarLevel = 0;
    this.nextChirp = 1;
    this.nextCricket = 0;
    this.dusk = 0;
  }

  setEnabled(on) {
    this.enabled = on;
    if (this.master) this.master.gain.value = on ? 0.8 : 0;
  }

  filter(type, freq, q) {
    const f = this.ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    return f;
  }

  loop(filter, vol) {
    const src = this.ctx.createBufferSource();
    src.buffer = this.noise;
    src.loop = true;
    src.playbackRate.value = 0.8 + Math.random() * 0.4;
    const gain = this.ctx.createGain();
    gain.gain.value = vol;
    src.connect(filter).connect(gain).connect(this.master);
    src.start();
    return { src, filter, gain };
  }

  burst({ type = 'lowpass', freq = 800, q = 1, dur = 0.15, vol = 0.3, pan = 0, at = 0 }) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime + at;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noise;
    const f = this.filter(type, freq, q);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(vol, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    const p = this.ctx.createStereoPanner();
    p.pan.value = pan;
    src.connect(f).connect(g).connect(p).connect(this.master);
    src.start(t, Math.random());
    src.stop(t + dur + 0.05);
  }

  tone(freqs, { dur = 0.12, vol = 0.08, type = 'sine', pan = 0, at = 0 }) {
    const t = this.ctx.currentTime + at;
    const o = this.ctx.createOscillator();
    o.type = type;
    const g = this.ctx.createGain();
    const p = this.ctx.createStereoPanner();
    p.pan.value = pan;
    o.frequency.setValueAtTime(freqs[0], t);
    freqs.slice(1).forEach((f, i) => o.frequency.exponentialRampToValueAtTime(f, t + (dur * (i + 1)) / freqs.length));
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(vol, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0008, t + dur);
    o.connect(g).connect(p).connect(this.master);
    o.start(t);
    o.stop(t + dur + 0.05);
  }

  flap(amt = 1) {
    this.burst({ freq: 380, q: 0.8, dur: 0.16, vol: 0.18 * amt });
  }

  rustle(amt) {
    this.burst({ type: 'highpass', freq: 2500, q: 0.5, dur: 0.25, vol: 0.12 * amt + 0.04, pan: Math.random() - 0.5 });
  }

  thud(amt) {
    this.burst({ freq: 160, q: 1, dur: 0.25, vol: 0.4 * amt });
  }

  splash(amt) {
    this.burst({ type: 'bandpass', freq: 1400, q: 0.6, dur: 0.35, vol: 0.15 * amt + 0.05 });
  }

  chime(n) {
    if (!this.ctx) return;
    const base = n >= 20 ? 523 : 660;
    [1, 1.25, 1.5, 2].forEach((m, i) => this.tone([base * m], { dur: 0.6, vol: 0.06, type: 'triangle', at: i * 0.07 }));
  }

  chirp() {
    const pan = Math.random() * 2 - 1;
    const kind = Math.floor(Math.random() * 3);
    const n = 2 + Math.floor(Math.random() * 4);
    for (let i = 0; i < n; i++) {
      const f = 1800 + Math.random() * 2200;
      if (kind === 0) this.tone([f, f * 1.4, f * 0.9], { dur: 0.12, vol: 0.025, pan, at: i * 0.16 });
      else if (kind === 1) this.tone([f * 1.3, f * 0.7], { dur: 0.22, vol: 0.02, pan, at: i * 0.28 });
      else this.tone([f * 0.5, f * 0.55], { dur: 0.3, vol: 0.02, type: 'triangle', pan, at: i * 0.4 });
    }
  }

  // ---------------------------------------------------------------- battle sounds
  // vol/pan come from the caller (distance + direction to the source)
  gun(w, vol = 1, pan = 0) {
    if (!this.ctx || vol < 0.02) return;
    if (w === 'blaster') {
      this.tone([900, 260], { dur: 0.09, vol: 0.07 * vol, type: 'square', pan });
      this.burst({ type: 'highpass', freq: 1800, q: 0.7, dur: 0.06, vol: 0.12 * vol, pan });
    } else if (w === 'shotgun') {
      this.burst({ freq: 900, q: 0.7, dur: 0.45, vol: 0.7 * vol, pan });
      this.tone([150, 45], { dur: 0.3, vol: 0.25 * vol, pan });
    } else if (w === 'sniper') {
      this.burst({ type: 'highpass', freq: 2200, q: 0.8, dur: 0.25, vol: 0.45 * vol, pan });
      this.tone([1500, 80], { dur: 0.35, vol: 0.12 * vol, type: 'sawtooth', pan });
    } else if (w === 'minigun') {
      this.burst({ type: 'bandpass', freq: 1500, q: 1.2, dur: 0.05, vol: 0.2 * vol, pan });
      this.tone([520, 300], { dur: 0.04, vol: 0.04 * vol, type: 'square', pan });
    }
  }

  explosion(vol = 1, pan = 0) {
    if (!this.ctx || vol < 0.02) return;
    this.burst({ freq: 420, q: 0.6, dur: 1.1, vol: 0.9 * vol, pan });
    this.tone([110, 28], { dur: 0.9, vol: 0.4 * vol, pan });
  }

  // comedic parrot-like squawk
  squawk(vol = 1, pan = 0) {
    if (!this.ctx || vol < 0.02) return;
    const f = 600 + Math.random() * 300;
    this.tone([f, f * 1.8, f * 0.7], { dur: 0.38, vol: 0.09 * vol, type: 'sawtooth', pan });
    this.tone([f * 1.01, f * 1.75, f * 0.72], { dur: 0.38, vol: 0.06 * vol, type: 'square', pan });
  }

  hitmark(kill = false) {
    if (!this.ctx) return;
    if (kill) {
      this.tone([700, 1400], { dur: 0.18, vol: 0.12, type: 'triangle' });
      this.tone([1050, 2100], { dur: 0.25, vol: 0.08, type: 'triangle', at: 0.08 });
    } else this.tone([1900], { dur: 0.05, vol: 0.06, type: 'triangle' });
  }

  hurt() {
    if (!this.ctx) return;
    this.burst({ freq: 300, q: 0.8, dur: 0.18, vol: 0.35 });
    this.squawk(0.6);
  }

  pickup() {
    if (!this.ctx) return;
    this.tone([660, 990], { dur: 0.14, vol: 0.07, type: 'triangle' });
    this.tone([990, 1320], { dur: 0.18, vol: 0.05, type: 'triangle', at: 0.07 });
  }

  empty() {
    if (!this.ctx) return;
    this.tone([180, 150], { dur: 0.04, vol: 0.06, type: 'square' });
  }

  plop() {
    if (!this.ctx) return;
    this.tone([260, 620, 300], { dur: 0.22, vol: 0.1, type: 'triangle' });
  }

  shieldUp(vol = 1, pan = 0) {
    if (!this.ctx) return;
    this.tone([300, 1200], { dur: 0.45, vol: 0.08 * vol, pan });
  }

  heal(vol = 1, pan = 0) {
    if (!this.ctx) return;
    [523, 659, 784].forEach((f, i) => this.tone([f], { dur: 0.25, vol: 0.06 * vol, type: 'triangle', pan, at: i * 0.08 }));
  }

  setJet(level) {
    this.jetLevel = level;
  }

  setStorm(level) {
    this.storm = level;
  }

  setRoar(level) {
    this.roarLevel = level;
  }

  // thunder arrives later the further away the bolt is; close ones crack first
  thunder(dist, pan = 0) {
    if (!this.ctx) return;
    const at = Math.min(2.5, dist / 340);
    const near = Math.max(0, 1 - dist / 120);
    const vol = Math.max(0.15, 1 - dist / 600);
    if (near > 0) this.burst({ type: 'highpass', freq: 1400, q: 0.6, dur: 0.35, vol: 0.8 * near, pan });
    this.burst({ freq: 180, q: 0.5, dur: 2.8, vol: 0.9 * vol, pan, at });
    this.tone([70, 32], { dur: 2.2, vol: 0.35 * vol, pan, at });
  }

  // electric buzz under a bolt that is about to land
  crackle(vol = 1, pan = 0) {
    if (!this.ctx || vol < 0.02) return;
    this.burst({ type: 'bandpass', freq: 3200, q: 2, dur: 0.5, vol: 0.25 * vol, pan });
    this.tone([1800, 2600, 1200], { dur: 0.4, vol: 0.03 * vol, type: 'square', pan });
  }

  update(dt, { speed, waterDist, dusk, inCanopy }) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.jetHiss.gain.gain.setTargetAtTime(this.jetLevel * 0.35, t, 0.08);
    this.jetRumble.gain.gain.setTargetAtTime(this.jetLevel * 0.6, t, 0.1);
    const sp = Math.min(1, speed / 45);
    this.wind.gain.gain.setTargetAtTime(0.03 + sp * sp * 0.4, t, 0.2);
    this.wind.filter.frequency.setTargetAtTime(350 + sp * 1400, t, 0.3);
    const st = this.storm;
    const howl = 0.6 + 0.4 * Math.sin(t * 0.9) * Math.sin(t * 0.37);
    this.rain.gain.gain.setTargetAtTime(st * 0.2, t, 0.4);
    this.gale.gain.gain.setTargetAtTime(st * 0.45 * howl, t, 0.3);
    this.gale.filter.frequency.setTargetAtTime(220 + howl * 260, t, 0.4);
    this.roar.gain.gain.setTargetAtTime(this.roarLevel * 0.9, t, 0.25);
    this.surf.gain.gain.setTargetAtTime(this.roarLevel * this.roarLevel * 0.35, t, 0.25);
    this.water.gain.gain.setTargetAtTime(Math.min(0.5, 30 / Math.max(waterDist, 10)) * 0.6, t, 0.3);
    this.insects.gain.gain.setTargetAtTime(0.02 + dusk * 0.02 + (inCanopy ? 0.01 : 0), t, 0.5);
    this.nextChirp -= dt;
    if (this.nextChirp < 0) {
      this.nextChirp = 0.8 + Math.random() * (dusk > 0.5 ? 6 : 2.5);
      if (dusk < 0.8) this.chirp();
    }
    if (dusk > 0.2) {
      this.nextCricket -= dt;
      if (this.nextCricket < 0) {
        this.nextCricket = 0.35 + Math.random() * 0.3;
        const pan = Math.random() * 2 - 1;
        for (let i = 0; i < 3; i++) this.tone([4300, 4400], { dur: 0.035, vol: 0.012 * dusk, type: 'square', pan, at: i * 0.06 });
      }
    }
  }
}
