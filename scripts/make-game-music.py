# "Harmattan Breeze" — an original, soothing Afrobeats-inspired instrumental loop for P.O.V.A "Spot the original".
# Synthesised entirely from code below (sine/noise oscillators and envelopes). No samples, recordings, presets or
# third-party material of any kind are used, so the project owns it outright; it is released as CC0 1.0
# (see public/game/audio/LICENSE.md).
#
# Regenerate (deterministic: fixed seed):
#   python3 scripts/make-game-music.py /tmp/loop.wav
#   ffmpeg -y -i /tmp/loop.wav -af loudnorm=I=-18:TP=-2:LRA=7 -ar 44100 -ac 2 -c:a libmp3lame -b:a 80k \
#     public/game/audio/harmattan-breeze-loop.mp3
#
# Musical sketch: 100 BPM, 16 bars in D major-ish (Gmaj7 · F#m7 · Em7 · A7sus), afrobeats kick/rim groove with a
# 3-2 clave feel, a swung 16th shaker, a soft log-drum bass, warm electric-piano chords and a highlife-style
# muted-guitar figure. Everything is rendered circularly, so the end flows into the start (seamless loop).
import numpy as np, wave, sys

SR = 44100
BPM = 100
BEAT = 60 / BPM
BAR = 4 * BEAT
N_BARS = 16
L = int(round(SR * BAR * N_BARS))
rng = np.random.default_rng(2026)
left = np.zeros(L); right = np.zeros(L)

def put(sig, t, pan=0.0, gain=1.0):
    """Adds a mono signal at time t (seconds), wrapping around the loop, with constant-power panning."""
    start = int(round(t * SR)) % L
    idx = (np.arange(len(sig)) + start) % L
    a = (pan + 1) * np.pi / 4
    np.add.at(left, idx, sig * gain * np.cos(a))
    np.add.at(right, idx, sig * gain * np.sin(a))

def hz(m): return 440 * 2 ** ((m - 69) / 12)
def tt(d): return np.arange(int(SR * d)) / SR

# ---- Drums ---------------------------------------------------------------------------------------------------
def kick():
    t = tt(0.35); f = 48 + 70 * np.exp(-t * 28)
    return np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t * 9) * np.minimum(t / 0.002, 1)
def rim():
    t = tt(0.09)
    return (0.6 * np.sin(2 * np.pi * 1650 * t) + 0.4 * rng.standard_normal(len(t)) * np.exp(-t * 90)) * np.exp(-t * 55)
def shaker(accent):
    t = tt(0.07); n = rng.standard_normal(len(t))
    n = np.diff(np.concatenate([[0], n]))  # crude high-pass: brighter, lighter
    return n * np.exp(-t * 60) * np.minimum(t / 0.006, 1) * (1.0 if accent else 0.55)
def conga(m):
    t = tt(0.3); f = hz(m) * (1 + 0.08 * np.exp(-t * 40))
    return np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t * 14)

K, Rm = kick(), rim()
SWING = 0.018  # late off-beat 16ths: the relaxed afro "lilt"
for bar in range(N_BARS):
    b0 = bar * BAR
    # Afrobeats kick: 1, the "and" of 2, 3 (light on the 4th bar of each phrase to breathe)
    for pos in ([0, 1.5, 2.0] if bar % 4 != 3 else [0, 2.0]):
        put(K, b0 + pos * BEAT, 0, 0.55)
    # Rim on a 3-2 clave-like pattern (16th positions)
    for s in ([0, 3, 6, 10, 12] if bar % 2 == 0 else [2, 4, 8, 11, 14]):
        put(Rm, b0 + s * BEAT / 4, 0.25, 0.10)
    for s in range(16):  # swung shaker
        put(shaker(s % 4 == 2), b0 + s * BEAT / 4 + (SWING if s % 2 else 0), -0.35, 0.05)
    for s, m in [(7, 62), (10, 57), (14, 62)]:  # soft conga answer phrase
        if bar % 2 == 1: put(conga(m), b0 + s * BEAT / 4, -0.2, 0.12)

# ---- Harmony --------------------------------------------------------------------------------------------------
CHORDS = [  # (bass root, voicing) — Gmaj7, F#m7, Em7, A7sus4
    (43, [59, 62, 66, 69]), (42, [57, 61, 64, 69]), (40, [55, 59, 62, 66]), (45, [57, 62, 64, 67])
]
def epiano(m, d):
    t = tt(d); f = hz(m)
    tone = np.sin(2 * np.pi * f * t + 0.6 * np.sin(2 * np.pi * f * t) * np.exp(-t * 3))  # gentle FM bell
    tone += 0.25 * np.sin(2 * np.pi * 2 * f * t) * np.exp(-t * 5)
    trem = 1 + 0.12 * np.sin(2 * np.pi * 4.2 * t)
    return tone * trem * np.exp(-t * 1.1) * np.minimum(t / 0.01, 1) * np.clip((d - t) / 0.25, 0, 1)
def logbass(m, d):
    t = tt(d); f = hz(m) * (1 + 0.5 * np.exp(-t * 30))  # the "log drum" pitch drop
    return (np.sin(2 * np.pi * np.cumsum(f) / SR) + 0.15 * np.sin(4 * np.pi * np.cumsum(f) / SR)) * np.exp(-t * 3.5) * np.minimum(t / 0.004, 1)
def pluck(m):
    t = tt(0.25); f = hz(m)
    return (np.sin(2 * np.pi * f * t) + 0.5 * np.sin(4 * np.pi * f * t) + 0.2 * np.sin(6 * np.pi * f * t)) * np.exp(-t * 22)

for bar in range(N_BARS):
    b0 = bar * BAR
    root, voicing = CHORDS[bar % 4]
    # e-piano: on the "and" of 1 and on 3 (syncopated comping)
    for pos, d in [(0.5, 1.4), (2.5, 1.4)]:
        for i, m in enumerate(voicing):
            put(epiano(m, d), b0 + pos * BEAT + i * 0.006, -0.1 + 0.07 * i, 0.055)
    # log-drum bass
    for pos, off, d in [(0, 0, 0.7), (1.5, 0, 0.45), (2.75, 7, 0.4), (3.5, 12, 0.35)]:
        put(logbass(root + off, d), b0 + pos * BEAT, 0, 0.32)
    # highlife muted guitar: repeating 16th figure through the chord tones, from the second phrase on
    if bar >= 4:
        fig = [voicing[1] + 12, voicing[2] + 12, voicing[3] + 12, voicing[2] + 12]
        for k, s in enumerate([1, 3, 6, 9, 11, 14]):
            put(pluck(fig[k % 4]), b0 + s * BEAT / 4 + (SWING if s % 2 else 0), 0.45, 0.06)

# Simple melody (bars 8-15): a calm call-and-response motif
MEL = [(0, 74, 1.0), (1.5, 76, 0.5), (2, 78, 1.5), (4, 76, 1.0), (5.5, 74, 0.5), (6, 71, 1.8)]
def flute(m, d):
    t = tt(d); f = hz(m) * (1 + 0.004 * np.sin(2 * np.pi * 5 * t) * np.minimum(t / 0.4, 1))
    ph = 2 * np.pi * np.cumsum(f) / SR
    return (np.sin(ph) + 0.12 * np.sin(2 * ph)) * np.minimum(t / 0.08, 1) * np.clip((d - t) / 0.2, 0, 1)
for rep in range(4):
    base = (8 + rep * 2) * BAR
    shift = [0, -2, 0, -3][rep]
    for pos, m, d in MEL:
        put(flute(m + shift, d * BEAT), base + pos * BEAT, 0.15, 0.045)

# ---- Space and mix --------------------------------------------------------------------------------------------
def room(x, delays=(0.031, 0.047, 0.071, 0.113), fb=0.28):
    y = x.copy()
    for d in delays:
        n = int(d * SR); y += fb * np.roll(x, n)
    return y
left, right = room(left), room(right, delays=(0.037, 0.053, 0.079, 0.109))
mix = np.stack([left, right], 1)
mix = np.tanh(mix * 1.2) / np.tanh(1.2)  # gentle soft-clip glue
mix /= np.max(np.abs(mix)); mix *= 0.85
pcm = (mix * 32767).astype(np.int16)
with wave.open(sys.argv[1], "wb") as w:
    w.setnchannels(2); w.setsampwidth(2); w.setframerate(SR); w.writeframes(pcm.tobytes())
print(f"{L / SR:.2f}s, {N_BARS} bars at {BPM} BPM")
