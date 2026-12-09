// Synthesised sounds: a wooden knock for moves, a sharper one for captures.
import { settings } from './settings.js';

let ctx;
function audio() {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    ctx = new AC();
  }
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}

function knock(freq, gain, decay, noiseAmt) {
  const a = audio();
  if (!a) return;
  const t = a.currentTime;
  const out = a.createGain();
  out.gain.value = gain;
  out.connect(a.destination);

  // body: short pitched thump
  const osc = a.createOscillator();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(freq * 1.6, t);
  osc.frequency.exponentialRampToValueAtTime(freq, t + 0.03);
  const og = a.createGain();
  og.gain.setValueAtTime(0.0001, t);
  og.gain.exponentialRampToValueAtTime(0.9, t + 0.004);
  og.gain.exponentialRampToValueAtTime(0.0001, t + decay);
  osc.connect(og).connect(out);
  osc.start(t); osc.stop(t + decay + 0.02);

  // click: filtered noise
  const len = Math.floor(a.sampleRate * 0.05);
  const buf = a.createBuffer(1, len, a.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len) ** 3;
  const src = a.createBufferSource();
  src.buffer = buf;
  const bp = a.createBiquadFilter();
  bp.type = 'bandpass'; bp.frequency.value = 2400; bp.Q.value = 1.2;
  const ng = a.createGain();
  ng.gain.value = noiseAmt;
  src.connect(bp).connect(ng).connect(out);
  src.start(t);
}

function tone(freqs, dur = 0.18, gain = 0.12, type = 'triangle') {
  const a = audio();
  if (!a) return;
  let t = a.currentTime;
  for (const f of freqs) {
    const o = a.createOscillator();
    o.type = type;
    o.frequency.value = f;
    const g = a.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(a.destination);
    o.start(t); o.stop(t + dur + 0.02);
    t += dur * 0.7;
  }
}

export const sound = {
  move() { if (settings.get('sound')) knock(170, 0.5, 0.08, 0.35); },
  capture() { if (settings.get('sound')) { knock(140, 0.6, 0.1, 0.8); } },
  check() { if (settings.get('sound')) tone([880, 1175], 0.12, 0.07, 'sine'); },
  castle() { if (settings.get('sound')) { knock(170, 0.45, 0.07, 0.35); setTimeout(() => knock(190, 0.4, 0.07, 0.3), 90); } },
  start() { if (settings.get('sound')) tone([523, 659], 0.16, 0.08); },
  end() { if (settings.get('sound')) tone([659, 523, 392], 0.2, 0.08); },
  lowTime() { if (settings.get('sound')) tone([1320], 0.06, 0.06, 'square'); },
  notify() { if (settings.get('sound')) tone([587, 784], 0.14, 0.08, 'sine'); },
  // pick the right sound for a move description from chess.js
  forMove(info, isCheck) {
    if (!info) return;
    if (isCheck) this.check();
    if (info.castle) this.castle();
    else if (info.captured) this.capture();
    else this.move();
  },
  unlock() { audio(); },
};
