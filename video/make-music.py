# PixOwO 介绍视频配乐（纯 numpy 合成，无外部素材）
# 96 BPM，一小节 2.5 秒，共 27 小节 = 67.5 秒，与 intro.html 的分镜切点对齐。
# 用法：python make-music.py [输出.wav]
import sys
import wave
import numpy as np

SR = 48000
BPM = 96.0
BEAT = 60.0 / BPM
BAR = 4 * BEAT
BARS = 27
DUR = BARS * BAR
N = int(round(SR * DUR))
rng = np.random.default_rng(20261128)


def hz(m):
    return 440.0 * 2 ** ((m - 69) / 12)


def add(buf, start, sig, gain=1.0, pan=0.0):
    """把单声道 sig 以等功率声像加到立体声 buf 的 start 秒处。"""
    i = int(round(start * SR))
    if i >= N or i < 0:
        return
    n = min(len(sig), N - i)
    a = (pan + 1) * np.pi / 4
    buf[i:i + n, 0] += sig[:n] * gain * np.cos(a)
    buf[i:i + n, 1] += sig[:n] * gain * np.sin(a)


def bandnoise(n, lo, hi):
    x = rng.standard_normal(n)
    X = np.fft.rfft(x)
    f = np.fft.rfftfreq(n, 1 / SR)
    w = 1 / (1 + np.exp(-(f - lo) / (lo * 0.12 + 1))) * 1 / (1 + np.exp((f - hi) / (hi * 0.12 + 1)))
    y = np.fft.irfft(X * w, n)
    return y / (np.max(np.abs(y)) + 1e-9)


def pad_note(f, dur, att=0.55, rel=1.4):
    """柔和的合成垫音：少量谐波 + 轻微失谐。"""
    n = int((dur + rel) * SR)
    t = np.arange(n) / SR
    env = np.minimum(1, t / att) * np.where(t < dur, 1.0, np.exp(-(t - dur) / (rel / 3.5)))
    out = np.zeros((n, 2))
    for ch, dets in enumerate([(-6, 3, 0), (5, -4, 0)]):
        for det in dets:
            ph = 2 * np.pi * f * 2 ** (det / 1200) * t + rng.uniform(0, 2 * np.pi)
            for k, a in ((1, 1.0), (2, 0.32), (3, 0.16), (4, 0.07), (5, 0.035)):
                out[:, ch] += a * np.sin(k * ph)
    trem = 1 + 0.06 * np.sin(2 * np.pi * 0.23 * t + rng.uniform(0, 6.28))
    return out * (env * trem)[:, None] / 3


def pluck(f, dur=1.1, bright=0.7):
    n = int(dur * SR)
    t = np.arange(n) / SR
    env = np.exp(-t / 0.24) * np.minimum(1, t / 0.004)
    sig = (np.sin(2 * np.pi * f * t)
           + bright * 0.5 * np.sin(2 * np.pi * 2 * f * t) * np.exp(-t / 0.13)
           + bright * 0.22 * np.sin(2 * np.pi * 3 * f * t) * np.exp(-t / 0.06))
    return sig * env


def bass(f, dur):
    n = int(dur * SR)
    t = np.arange(n) / SR
    env = np.minimum(1, t / 0.012) * np.exp(-t / (dur * 1.2))
    env *= np.minimum(1, (dur - t) / 0.04)
    sig = np.tanh(1.8 * (np.sin(2 * np.pi * f * t) + 0.4 * np.sin(2 * np.pi * 2 * f * t) + 0.15 * np.sin(2 * np.pi * 3 * f * t)))
    return sig * env


def kick():
    n = int(0.36 * SR)
    t = np.arange(n) / SR
    f = 52 + 95 * np.exp(-t / 0.03)
    ph = 2 * np.pi * np.cumsum(f) / SR
    return np.sin(ph) * np.exp(-t / 0.13) + 0.12 * rng.standard_normal(n) * np.exp(-t / 0.004)


def snap():
    n = int(0.2 * SR)
    t = np.arange(n) / SR
    return bandnoise(n, 1100, 5200) * np.exp(-t / 0.038)


def hat():
    n = int(0.07 * SR)
    t = np.arange(n) / SR
    return bandnoise(n, 7000, 15000) * np.exp(-t / 0.013)


def bell(f, dur=3.2):
    n = int(dur * SR)
    t = np.arange(n) / SR
    sig = np.zeros(n)
    for ratio, amp, tau in ((1, 1.0, 1.25), (2.0, 0.45, 0.8), (3.01, 0.22, 0.5), (4.2, 0.1, 0.3), (5.43, 0.06, 0.2)):
        sig += amp * np.sin(2 * np.pi * f * ratio * t) * np.exp(-t / tau)
    return sig * np.minimum(1, t / 0.003)


def whoosh(dur=0.95, rising=True):
    n = int(dur * SR)
    x = np.arange(n) / n
    lo = bandnoise(n, 260, 1400)
    hi = bandnoise(n, 1400, 7000)
    mix = x if rising else 1 - x
    return (lo * (1 - mix) + hi * mix) * np.sin(np.pi * x) ** 2


def tick():
    n = int(0.06 * SR)
    t = np.arange(n) / SR
    return np.sin(2 * np.pi * 1700 * t) * np.exp(-t / 0.009) + 0.5 * np.sin(2 * np.pi * 2550 * t) * np.exp(-t / 0.005)


def make_ir(dur=2.3, decay=0.55):
    n = int(dur * SR)
    t = np.arange(n) / SR
    ir = np.stack([bandnoise(n, 180, 8500) for _ in range(2)], 1) * np.exp(-t / decay)[:, None]
    pre = int(0.014 * SR)
    ir[:pre] *= np.linspace(0, 1, pre)[:, None]
    return ir / np.sqrt(np.sum(ir ** 2, axis=0))


def reverb(x, ir, wet):
    out = np.zeros_like(x)
    for c in range(2):
        n = len(x) + len(ir) - 1
        nfft = 1 << (n - 1).bit_length()
        y = np.fft.irfft(np.fft.rfft(x[:, c], nfft) * np.fft.rfft(ir[:, c], nfft), nfft)
        out[:, c] = y[:len(x)]
    return x + wet * out


def bar_env(buf, points):
    """按小节给整条总线做增益自动化：points = [(小节号, 增益), ...]，小节之间线性过渡。"""
    t = np.arange(N) / SR
    xs = [p[0] * BAR for p in points]
    ys = [p[1] for p in points]
    return buf * np.interp(t, xs, ys)[:, None]


def norm_peak(buf, peak):
    m = np.max(np.abs(buf))
    return buf * (peak / m) if m > 0 else buf


def high_shelf(x, f0, gain_db):
    """母带高频搁架：整体偏暗的合成音色补一点空气感。"""
    n = len(x)
    f = np.fft.rfftfreq(n, 1 / SR)
    g = 10 ** (gain_db / 20 / (1 + np.exp(-(np.log2(np.maximum(f, 1.0)) - np.log2(f0)) / 0.4)))
    return np.stack([np.fft.irfft(np.fft.rfft(x[:, c]) * g, n) for c in range(2)], 1)


# ── 和声：每小节一个和弦 ──────────────────────────────────────────
CH = {
    'C':    dict(bass=36, pad=[60, 64, 67, 74], arp=[60, 64, 67, 72, 74, 76]),
    'G/B':  dict(bass=35, pad=[59, 62, 67, 74], arp=[59, 62, 67, 71, 74, 79]),
    'Am7':  dict(bass=33, pad=[57, 60, 64, 67], arp=[57, 60, 64, 67, 72, 76]),
    'Fmaj7': dict(bass=29, pad=[53, 57, 60, 64], arp=[53, 57, 60, 64, 69, 72]),
    'G':    dict(bass=31, pad=[55, 59, 62, 69], arp=[55, 59, 62, 67, 71, 74]),
    'Em7':  dict(bass=28, pad=[52, 55, 59, 62], arp=[52, 55, 59, 62, 67, 71]),
    'Gsus': dict(bass=31, pad=[55, 60, 62, 67], arp=[55, 60, 62, 67, 72, 74]),
}
PROG = (['Am7', 'Fmaj7', 'Gsus']            # 0-2   钩子
        + ['Fmaj7', 'G']                      # 3-4   标志
        + ['C', 'G/B', 'Am7', 'Fmaj7']        # 5-8   在线浏览
        + ['C', 'G/B', 'Am7']                 # 9-11  下载即留档
        + ['Fmaj7', 'G', 'Em7', 'Am7']        # 12-15 本地资料库
        + ['Fmaj7', 'G']                      # 16-17 作品查看器
        + ['C', 'G/B', 'Am7', 'Fmaj7']        # 18-21 订阅与保护
        + ['Fmaj7', 'G']                      # 22-23 备份与迁移
        + ['C', 'Fmaj7', 'C'])                # 24-26 结尾
assert len(PROG) == BARS

pad = np.zeros((N, 2))
arp = np.zeros((N, 2))
bas = np.zeros((N, 2))
drm = np.zeros((N, 2))
fx = np.zeros((N, 2))

PATTERNS = ([0, 2, 3, 2, 4, 2, 3, 5], [0, 3, 2, 4, 3, 5, 4, 2], [1, 2, 3, 4, 5, 4, 3, 2])

for b, name in enumerate(PROG):
    ch = CH[name]
    t0 = b * BAR
    # 垫音：整小节，略微重叠
    for m in ch['pad']:
        n = pad_note(hz(m), BAR)
        i = int(round(t0 * SR))
        k = min(len(n), N - i)
        pad[i:i + k] += n[:k]
    # 琶音：八分音符
    if b >= 3:
        pat = PATTERNS[b % 3]
        for e in range(8):
            if b < 5 and e % 2 == 1:
                continue                      # 标志段只弹四分音符
            if b >= 26 and e > 0:
                break
            m = ch['arp'][pat[e]] + 12
            vel = (0.9 if e % 4 == 0 else 0.62) * rng.uniform(0.9, 1.05)
            sig = pluck(hz(m)) * vel
            pan = 0.35 if e % 2 == 0 else -0.35
            add(arp, t0 + e * BEAT / 2, sig, 1.0, pan)
            for d, g, pp in ((1, 0.34, -pan), (2, 0.14, pan)):   # 附点八分延迟
                add(arp, t0 + e * BEAT / 2 + d * BEAT * 0.75, sig, g, pp)
    # 低音：根音放在 82–130 Hz，小音箱也听得到
    if 5 <= b <= 25:
        f = hz(ch['bass'] + 12)
        if b < 24:
            add(bas, t0, bass(f, BEAT * 1.4), 1.0)
            add(bas, t0 + BEAT * 1.5, bass(f, BEAT * 0.45), 0.7)
            add(bas, t0 + BEAT * 2, bass(f, BEAT * 1.2), 0.9)
            add(bas, t0 + BEAT * 3.5, bass(f, BEAT * 0.4), 0.6)
        else:
            add(bas, t0, bass(f, BAR * 0.95), 0.9)
    elif b == 26:
        add(bas, t0, bass(hz(ch['bass'] + 12), BAR * 0.9), 0.9)
    elif b < 3:
        add(bas, t0, bass(hz(ch['bass'] + 12), BAR * 0.9), 0.4)   # 钩子段的低沉长音
    # 鼓
    if 5 <= b <= 23:
        light = b in (16, 17)
        for beat in range(4):
            tb = t0 + beat * BEAT
            if beat in (0, 2) and not (light and beat == 2):
                add(drm, tb, kick(), 1.0)
            if beat in (1, 3) and not light:
                add(drm, tb, snap(), 1.25, 0.1)
            for e in range(2):
                vel = 0.9 if e == 0 else 0.5
                add(drm, tb + e * BEAT / 2, hat(), 1.5 * vel * rng.uniform(0.8, 1.1), -0.25 if e else 0.25)
        if not light:
            add(drm, t0 + BEAT * 3.75, hat(), 0.7, 0.3)
    if b == 24:
        add(drm, t0, kick(), 0.9)

# 标志与结尾的铃音
for i, m in enumerate((81, 84, 88, 91)):
    add(fx, 3 * BAR + i * 0.085, bell(hz(m)), 0.9 - i * 0.12, (-0.5, 0.5, -0.25, 0.25)[i])
for i, m in enumerate((79, 84, 88, 91)):
    add(fx, 24 * BAR + i * 0.09, bell(hz(m)), 0.8 - i * 0.1, (0.4, -0.4, 0.2, -0.2)[i])
add(fx, 26 * BAR, bell(hz(84), 3.0), 0.7, 0.0)
add(fx, 26 * BAR + 0.02, bell(hz(79), 3.0), 0.45, 0.3)

# 转场气流声：分镜切点都在小节线上
for bar in (3, 5, 9, 12, 16, 18, 22, 24):
    add(fx, bar * BAR - 0.5, whoosh(0.95, rising=True), 1.0, -0.2)
    add(fx, bar * BAR - 0.45, whoosh(0.95, rising=True), 0.8, 0.3)
# 钩子段：信息消失时的低沉下行
for i, m in enumerate((69, 67, 64, 60)):
    add(fx, 2.35 + i * 0.3, pluck(hz(m), 1.4, 0.25), 0.5, (-0.4, 0.4, -0.2, 0.2)[i])
# 界面轻响：下载点击、资料入库
add(fx, 12.5 + 8.75, tick(), 1.0, 0.3)
for i in range(5):
    add(fx, 22.5 + 2.9 + i * 0.28, tick(), 0.55, 0.2)

# ── 混音 ──────────────────────────────────────────────────────────
pad = norm_peak(bar_env(pad, [(0, 0.85), (3, 0.95), (5, 1.0), (24, 1.0), (26, 0.9)]), 0.17)
arp = norm_peak(bar_env(arp, [(0, 0.0), (3, 0.8), (5, 1.0), (24, 0.8), (26, 0.55)]), 0.25)
bas = norm_peak(bas, 0.17)
drm = norm_peak(drm, 0.24)
fx = norm_peak(fx, 0.17)

wet = reverb(pad * 0.9 + arp + fx + drm * 0.12, make_ir(), 0.22)
mix = wet + bas + drm * 0.88

# 首尾淡入淡出
t = np.arange(N) / SR
fade = np.minimum(1, t / 0.8) * np.clip((DUR - 0.12 - t) / 2.2, 0, 1) ** 1.3
mix *= fade[:, None]
mix = high_shelf(mix, 3000.0, 4.5)
mix = np.tanh(mix * 1.15) / 1.15
peak = np.max(np.abs(mix))
mix *= 10 ** (-1.5 / 20) / peak

out = sys.argv[1] if len(sys.argv) > 1 else 'music.wav'
pcm = np.clip(mix * 32767, -32768, 32767).astype('<i2')
with wave.open(out, 'wb') as w:
    w.setnchannels(2)
    w.setsampwidth(2)
    w.setframerate(SR)
    w.writeframes(pcm.tobytes())
rms = np.sqrt(np.mean(mix ** 2))
print(f'{out}: {DUR:.1f}s, peak {20 * np.log10(np.max(np.abs(mix))):.1f} dBFS, rms {20 * np.log10(rms):.1f} dBFS')
