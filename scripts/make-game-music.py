# Original ambient loop for P.O.V.A "Spot the Original" (synthesised from scratch; released by the project as CC0).
# Regenerate: python3 scripts/make-game-music.py /tmp/loop.wav && ffmpeg -i /tmp/loop.wav -af loudnorm=I=-14:TP=-1.5:LRA=7 -ar 44100 -ac 1 -b:a 96k public/game/audio/spot-the-original-loop.mp3
import numpy as np, wave, sys
SR = 44100; BAR = 4.0; N_BARS = 4; L = int(SR * BAR * N_BARS)
out = np.zeros(L)
def add_circular(sig, start):
    idx = (np.arange(len(sig)) + start) % L
    np.add.at(out, idx, sig)
def hz(m): return 440 * 2 ** ((m - 69) / 12)
chords = [[60, 64, 67, 71], [57, 60, 64, 67], [53, 57, 60, 64], [55, 59, 62, 67]]  # Cmaj7 Am7 Fmaj7 G (mid register: audible on phone/laptop speakers)
t_pad = np.arange(int(SR * (BAR + 2.0))) / SR
env_pad = np.minimum(t_pad / 1.2, 1) * np.clip((BAR + 2.0 - t_pad) / 2.0, 0, 1)
for b, ch in enumerate(chords):
    sig = np.zeros_like(t_pad)
    for m in ch:
        f = hz(m)
        sig += np.sin(2*np.pi*f*t_pad) + 0.5*np.sin(2*np.pi*f*1.003*t_pad) + 0.3*np.sin(2*np.pi*2*f*t_pad) + 0.12*np.sin(2*np.pi*3*f*t_pad)
    add_circular(0.05 * sig * env_pad, int((b * BAR - 0.6) * SR))
# soft plucked arpeggio, 8th notes
t_pl = np.arange(int(SR * 1.6)) / SR
env_pl = np.exp(-t_pl * 3.2) * np.minimum(t_pl / 0.008, 1)
pattern = [0, 2, 1, 3, 2, 1, 3, 2]
for b, ch in enumerate(chords):
    for i in range(8):
        f = hz(ch[pattern[i]] + 12)
        s = (np.sin(2*np.pi*f*t_pl) + 0.4*np.sin(2*np.pi*2*f*t_pl) + 0.15*np.sin(2*np.pi*3*f*t_pl)) * env_pl
        add_circular(0.09 * (0.8 if i % 2 else 1.0) * s, int((b * BAR + i * 0.5) * SR))
out /= np.max(np.abs(out)); out *= 0.9
pcm = (out * 32767).astype(np.int16)
with wave.open(sys.argv[1], "wb") as w:
    w.setnchannels(1); w.setsampwidth(2); w.setframerate(SR); w.writeframes(pcm.tobytes())
