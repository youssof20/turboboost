// "Does this sound code-made?" measurements, after earshot's realness signals
// (github.com/Leonxlnx/earshot, earshot/realness.py). Synth tells: energy in a few pure lines, frames that are one
// tone, dead-steady pitch, mathematically smooth envelopes, Gaussian (non-crackly) noise.
// usage: npm run realness -- [--wav out/reference.wav]
import { readFileSync } from 'node:fs';
import { parseWav } from '../src/audio/wav.ts';
import { fft } from './fft.ts';

const argv = process.argv.slice(2);
const wavPath = argv.includes('--wav') ? argv[argv.indexOf('--wav') + 1]! : 'out/reference.wav';

export function realness(x: Float32Array, sr: number) {
  const N = 2048, hop = 512;
  const win = Float64Array.from({ length: N }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
  const kLo = Math.ceil((40 * N) / sr), kHi = Math.floor((15000 * N) / sr);
  const frames: Float64Array[] = [];
  const energy: number[] = [];
  for (let s = 0; s + N <= x.length; s += hop) {
    const re = new Float64Array(N), im = new Float64Array(N);
    for (let i = 0; i < N; i++) re[i] = x[s + i]! * win[i]!;
    fft(re, im);
    const S = new Float64Array(kHi - kLo);
    let e = 0;
    for (let k = kLo; k < kHi; k++) { const p = re[k]! ** 2 + im[k]! ** 2 + 1e-30; S[k - kLo] = p; e += p; }
    frames.push(S); energy.push(10 * Math.log10(e));
  }
  const eMax = Math.max(...energy);
  const act = energy.map((e) => e > eMax - 50);
  // tonal frames: strongest peak (+-2 bins) holds over half the frame energy; plus pitch path for wobble
  let tonal = 0, nAct = 0;
  const pitch: (number | null)[] = [];
  const avg = new Float64Array(kHi - kLo);
  frames.forEach((S, fi) => {
    let tot = 0, bi = 2;
    for (let k = 0; k < S.length; k++) { tot += S[k]!; avg[k]! += S[k]!; if (S[k]! > S[bi]!) bi = k; }
    bi = Math.min(Math.max(bi, 2), S.length - 3);
    let pk = 0; for (let o = -2; o <= 2; o++) pk += S[bi + o]!;
    const isTonal = act[fi]! && pk / tot > 0.5;
    if (act[fi]) nAct++;
    if (isTonal) tonal++;
    if (isTonal) {
      const a = Math.log(S[bi - 1]!), b = Math.log(S[bi]!), c = Math.log(S[bi + 1]!);
      const f = ((bi + kLo + (0.5 * (a - c)) / (a - 2 * b + c - 1e-12)) * sr) / N;
      pitch.push(1200 * Math.log2(Math.max(f, 20)));
    } else pitch.push(null);
  });
  const d2: number[] = [];
  for (let i = 2; i < pitch.length; i++) {
    const [p0, p1, p2] = [pitch[i - 2], pitch[i - 1], pitch[i]];
    if (p0 != null && p1 != null && p2 != null) d2.push(Math.abs(p2 - 2 * p1 + p0));
  }
  const med = (v: number[]) => { const s = [...v].sort((a, b) => a - b); return s.length ? s[s.length >> 1]! : NaN; };
  // line share: top 1% of averaged bins
  const sorted = [...avg].sort((a, b) => b - a);
  const tot = sorted.reduce((a, b) => a + b, 0);
  const top = sorted.slice(0, Math.max(1, Math.floor(sorted.length * 0.01))).reduce((a, b) => a + b, 0);
  // envelope residual: 5 ms log energy vs 35 ms median trend
  const n5 = Math.round(sr * 0.005);
  const e5: number[] = [];
  for (let s = 0; s + n5 <= x.length; s += n5) { let e = 0; for (let i = 0; i < n5; i++) e += x[s + i]! ** 2; e5.push(10 * Math.log10(e / n5 + 1e-30)); }
  const e5max = Math.max(...e5);
  const res: number[] = [];
  for (let i = 3; i < e5.length - 3; i++) if (e5[i]! > e5max - 40) res.push(Math.abs(e5[i]! - med(e5.slice(i - 3, i + 4))));
  // texture kurtosis of the 2-8 kHz band over its 10 ms envelope (3 = Gaussian, higher = crackly/real air)
  const bp = bandpass(x, sr, 2000, 8000);
  const nE = Math.round(sr * 0.01);
  let acc = 0; const env = new Float64Array(bp.length);
  for (let i = 0; i < bp.length; i++) { acc += bp[i]! ** 2; if (i >= nE) acc -= bp[i - nE]! ** 2; env[i] = Math.sqrt(Math.max(acc, 0) / nE) + 1e-9; }
  let m2 = 0, m4 = 0, cnt = 0; let envMax = 0; for (const v of env) if (v > envMax) envMax = v;
  for (let i = nE; i < bp.length; i++) if (env[i]! > envMax * 0.01) { const z = bp[i]! / env[i]!; m2 += z * z; m4 += z ** 4; cnt++; }
  return {
    tonalFrames: tonal / Math.max(1, nAct),
    lineShare: top / tot,
    pitchWobble: Math.log10(med(d2) + 0.01),
    envResidDb: Math.log10(med(res) + 0.01),
    textureKurt: cnt ? (m4 / cnt) / ((m2 / cnt) ** 2) : NaN,
  };
}

function bandpass(x: Float32Array, sr: number, lo: number, hi: number): Float64Array {
  // 2nd-order HP then LP, run twice (4th order each side)
  const out = Float64Array.from(x);
  const biquad = (f: number, hp: boolean) => {
    const w = (2 * Math.PI * f) / sr, al = Math.sin(w) / Math.SQRT2, c = Math.cos(w);
    const b0 = hp ? (1 + c) / 2 : (1 - c) / 2, b1 = hp ? -(1 + c) : 1 - c, a0 = 1 + al;
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let i = 0; i < out.length; i++) {
      const xi = out[i]!;
      const y = (b0 * xi + b1 * x1 + b0 * x2 + 2 * c * y1 - (1 - al) * y2) / a0;
      x2 = x1; x1 = xi; y2 = y1; y1 = y; out[i] = y;
    }
  };
  biquad(lo, true); biquad(lo, true); biquad(hi, false); biquad(hi, false);
  return out;
}

{
  const w = parseWav(new Uint8Array(readFileSync(wavPath)));
  const r = realness(w.channels[0]!, w.sampleRate);
  console.log(`file ${wavPath}`);
  console.log(`  tonal frames   ${(r.tonalFrames * 100).toFixed(1)} %   (synth tell: high; one pure tone per frame)`);
  console.log(`  line share     ${(r.lineShare * 100).toFixed(1)} %   (energy in the top 1% of bins)`);
  console.log(`  pitch wobble   ${r.pitchWobble.toFixed(2)}     (log10 cents; low = dead-steady oscillator)`);
  console.log(`  envelope grain ${r.envResidDb.toFixed(2)}     (log10 dB; low = mathematically smooth)`);
  console.log(`  noise kurtosis ${r.textureKurt.toFixed(2)}     (3 = Gaussian synth noise; real air is crackly, > 3)`);
}
