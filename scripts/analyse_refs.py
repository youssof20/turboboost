"""Deep analysis of real turbo recordings in reference-real/ (not committed: third-party audio).

Per file: long-term spectrum (1/3 octave), spectrogram + envelope plots, flutter pulse detection (rate, count,
slow-down, attack/decay, per-pulse spectrum and pitch glide), tonal whistle tracking, envelope modulation spectrum,
and the realness signals (kurtosis, line share). Writes out/refs/<name>.png and out/refs/summary.json.

    python scripts/analyse_refs.py [files...]     (defaults to reference-real/*.mp3 and out/*.wav renders)
"""
import glob
import json
import os
import subprocess
import sys

import numpy as np
from scipy import signal as sg

import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt

SR = 44100
OUT = 'out/refs'
THIRD = [25 * 2 ** (k / 3) for k in range(0, 30)]  # 25 Hz .. ~12.7 kHz


def load(path):
    raw = subprocess.run(['ffmpeg', '-v', 'error', '-i', path, '-ac', '1', '-ar', str(SR), '-f', 'f32le', '-'],
                         capture_output=True, check=True).stdout
    x = np.frombuffer(raw, np.float32).astype(np.float64)
    return x / (np.abs(x).max() + 1e-12)


def band(x, lo, hi, order=4):
    sos = sg.butter(order, [lo, hi], 'band', fs=SR, output='sos')
    return sg.sosfiltfilt(sos, x)


def env_db(x, win_s=0.005):
    n = int(win_s * SR)
    e = np.sqrt(np.convolve(x ** 2, np.ones(n) / n, 'same') + 1e-12)
    return 20 * np.log10(e)


def third_octave(x):
    f, P = sg.welch(x, SR, nperseg=8192)
    out = []
    for c in THIRD:
        lo, hi = c / 2 ** (1 / 6), c * 2 ** (1 / 6)
        m = (f >= lo) & (f < hi)
        out.append(10 * np.log10(P[m].sum() + 1e-20) if m.any() else -200)
    out = np.array(out)
    return (out - out.max()).round(1).tolist()


def stft(x, n=2048, hop=256):
    f, t, Z = sg.stft(x, SR, nperseg=n, noverlap=n - hop, window='hann')
    return f, t, np.abs(Z) ** 2 + 1e-20


def flutter_pulses(x):
    """pulses = peaks of the 400 Hz-6 kHz envelope (engine fundamentals mostly below 400 Hz),
    after removing the slow trend so a whistle bed does not hide them."""
    b = band(x, 400, 6000)
    e = env_db(b, 0.004)
    hop = int(0.001 * SR)
    e = e[::hop]  # 1 kHz envelope
    trend = sg.medfilt(e, 151)  # 150 ms trend
    d = e - trend
    peaks, props = sg.find_peaks(d, height=4, distance=25, prominence=5)  # >=25 ms apart, 5 dB pops above trend
    pulses = []
    for p in peaks:
        # attack: from -10 dB before peak; decay: to -10 dB after (ms)
        a = p
        while a > 0 and e[a] > e[p] - 10 and p - a < 80:
            a -= 1
        z = p
        while z < len(e) - 1 and e[z] > e[p] - 10 and z - p < 300:
            z += 1
        pulses.append({'t': p / 1000, 'level_db': float(e[p]), 'pop_db': float(d[p]),
                       'attack_ms': int(p - a), 'decay10_ms': int(z - p)})
    return pulses, e, trend


def group_trains(pulses, max_gap=0.2):
    trains, cur = [], []
    for p in pulses:
        if cur and p['t'] - cur[-1]['t'] > max_gap:
            if len(cur) >= 3:
                trains.append(cur)
            cur = []
        cur.append(p)
    if len(cur) >= 3:
        trains.append(cur)
    out = []
    for tr in trains:
        t = np.array([p['t'] for p in tr])
        ioi = np.diff(t) * 1000
        lv = np.array([p['level_db'] for p in tr])
        out.append({
            'start': round(float(t[0]), 3), 'count': len(tr), 'dur_s': round(float(t[-1] - t[0]), 3),
            'ioi_ms': ioi.round(0).astype(int).tolist(),
            'rate_start_hz': round(1000 / float(np.mean(ioi[:2])), 1), 'rate_end_hz': round(1000 / float(np.mean(ioi[-2:])), 1),
            'ioi_jitter_pct': round(float(np.std(np.diff(ioi)) / np.mean(ioi) * 100), 1) if len(ioi) > 2 else 0,
            'level_drop_db': round(float(lv[0] - lv[-1]), 1), 'level_db': lv.round(1).tolist(),
            'attack_ms': [p['attack_ms'] for p in tr], 'decay10_ms': [p['decay10_ms'] for p in tr],
        })
    return out


def pulse_spectra(x, train, f, t, S):
    """centroid, peak frequency and 1/3-oct shape of each pulse (40 ms window from its peak), and the
    in-pulse glide of the strongest 1-8 kHz component."""
    res = []
    for k, tp in enumerate([train['start'] + 0] + []):
        pass
    for tp in train['times']:
        i0 = np.searchsorted(t, tp - 0.005)
        i1 = np.searchsorted(t, tp + 0.04)
        seg = S[:, i0:i1]
        if seg.shape[1] < 2:
            continue
        m = seg.mean(axis=1)
        sel = (f > 150) & (f < 10000)
        cen = float((f[sel] * m[sel]).sum() / m[sel].sum())
        hi = (f > 1000) & (f < 8000)
        tr = [float(f[hi][np.argmax(seg[hi, j])]) for j in range(seg.shape[1])]
        res.append({'centroid': round(cen), 'peak_1_8k': round(float(np.median(tr))),
                    'glide_pct': round((tr[-1] - tr[0]) / max(tr[0], 1) * 100, 1)})
    return res


def whistle_track(f, t, S):
    """strongest 1-9 kHz line per frame and how far it stands above the local median (prominence, dB)"""
    sel = (f >= 1000) & (f <= 9000)
    Ss = S[sel]
    fs = f[sel]
    i = Ss.argmax(axis=0)
    pk = Ss[i, np.arange(Ss.shape[1])]
    med = np.median(Ss, axis=0)
    prom = 10 * np.log10(pk / med)
    return fs[i], prom


def realness(x):
    b = band(x, 2000, 8000)
    n = int(0.01 * SR)
    env = np.sqrt(np.convolve(b ** 2, np.ones(n) / n, 'same')) + 1e-9
    z = b / env
    z = z[env > env.max() * 0.01]
    kurt = float(np.mean(z ** 4) / np.mean(z ** 2) ** 2)
    f, P = sg.welch(x, SR, nperseg=2048)
    s = (f >= 40) & (f <= 15000)
    Pb = np.sort(P[s])[::-1]
    return {'kurtosis_2_8k': round(kurt, 2), 'line_share_pct': round(float(Pb[:max(1, len(Pb) // 100)].sum() / Pb.sum() * 100), 1)}


def mod_spectrum(e_1k):
    """modulation spectrum of the mid-band envelope: where the flutter rate lives (Hz)"""
    e = e_1k - np.mean(e_1k)
    f, P = sg.welch(e, 1000, nperseg=min(1024, len(e)))
    s = (f >= 3) & (f <= 40)
    order = np.argsort(P[s])[::-1][:3]
    return [round(float(v), 1) for v in f[s][order]]


def analyse(path):
    name = os.path.splitext(os.path.basename(path))[0]
    x = load(path)
    f, t, S = stft(x)
    pulses, e, trend = flutter_pulses(x)
    trains = group_trains(pulses)
    for tr in trains:
        tr['times'] = [p['t'] for p in pulses if tr['start'] - 1e-6 <= p['t'] <= tr['start'] + tr['dur_s'] + 1e-6]
        tr['pulses'] = pulse_spectra(x, tr, f, t, S)
    wf, wp = whistle_track(f, t, S)
    tonal = wp > 15
    lt = third_octave(x)
    # split energy shares
    def share(lo, hi):
        ff, P = sg.welch(x, SR, nperseg=8192)
        return float(P[(ff >= lo) & (ff < hi)].sum() / P[(ff >= 20)].sum() * 100)
    summary = {
        'file': os.path.basename(path), 'dur_s': round(len(x) / SR, 2),
        'third_octave_db': dict(zip([round(c) for c in THIRD], lt)),
        'energy_share_pct': {k: round(share(*v), 1) for k, v in
                             {'<150': (20, 150), '150-500': (150, 500), '500-1.5k': (500, 1500),
                              '1.5-4k': (1500, 4000), '4-10k': (4000, 10000), '>10k': (10000, 20000)}.items()},
        'whistle': {
            'tonal_frames_pct': round(float(tonal.mean() * 100), 1),
            'pitch_hz_p10_p50_p90': [round(float(np.percentile(wf[tonal], q))) for q in (10, 50, 90)] if tonal.any() else None,
            'prominence_db_p50': round(float(np.median(wp)), 1),
        },
        'envelope_mod_peaks_hz': mod_spectrum(e[::1] if len(e) < 200000 else e),
        'trains': [{k: v for k, v in tr.items() if k != 'times'} for tr in trains],
        'realness': realness(x),
    }
    # plot
    fig, ax = plt.subplots(3, 1, figsize=(14, 10), sharex=True, gridspec_kw={'height_ratios': [3, 1, 1]})
    sel = f <= 12000
    ax[0].pcolormesh(t, f[sel], 10 * np.log10(S[sel] / S.max()), vmin=-80, vmax=0, shading='auto', cmap='magma')
    ax[0].set_ylabel('Hz')
    ax[0].set_title(name)
    ax[0].plot(t[tonal], wf[tonal], '.', ms=2, c='cyan')
    te = np.arange(len(e)) / 1000
    ax[1].plot(te, e, lw=0.6)
    ax[1].plot(te, trend, lw=0.8)
    for p in pulses:
        ax[1].axvline(p['t'], c='r', lw=0.4)
    ax[1].set_ylabel('0.4-6k env dB')
    # spectral centroid
    cen = (f[:, None] * S).sum(0) / S.sum(0)
    ax[2].plot(t, cen)
    ax[2].set_ylabel('centroid Hz')
    plt.tight_layout()
    plt.savefig(f'{OUT}/{name}.png', dpi=70)
    plt.close()
    return summary


if __name__ == '__main__':
    os.makedirs(OUT, exist_ok=True)
    files = sys.argv[1:] or sorted(glob.glob('reference-real/*.mp3'))
    res = [analyse(p) for p in files]
    json.dump(res, open(f'{OUT}/summary.json', 'w'), indent=1)
    for r in res:
        print(json.dumps({k: r[k] for k in ('file', 'energy_share_pct', 'whistle', 'envelope_mod_peaks_hz', 'realness')}))
        for tr in r['trains']:
            print('   train', {k: tr[k] for k in ('start', 'count', 'dur_s', 'rate_start_hz', 'rate_end_hz', 'ioi_jitter_pct', 'level_drop_db')})
            print('     ioi', tr['ioi_ms'], 'attack', tr['attack_ms'], 'decay10', tr['decay10_ms'])
            print('     pulses', [(p['centroid'], p['peak_1_8k'], p['glide_pct']) for p in tr['pulses']])
