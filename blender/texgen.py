# Procedural texture generator, runs inside Blender (bpy + numpy).
# All terrain/surface maps tile seamlessly; leaf/feather atlases use alpha.
import bpy, numpy as np, os, math

ROOT = r"C:\Users\Chandra.Ramadhan\Documents\playground\3d-game"
TEX = os.path.join(ROOT, "blender", "textures")
os.makedirs(TEX, exist_ok=True)
F32 = np.float32


def rng(seed):
    return np.random.default_rng(seed)


def grid(w, h=None):
    h = h or w
    u = (np.arange(w, dtype=F32) + 0.5) / w
    v = (np.arange(h, dtype=F32) + 0.5) / h
    return np.meshgrid(u, v)  # rows = v (row 0 is bottom in Blender)


def lattice(px, py, seed):
    return rng(seed).random((py, px)).astype(F32)


def sample(lat, x, y):
    py, px = lat.shape
    x0 = np.floor(x).astype(np.int32)
    y0 = np.floor(y).astype(np.int32)
    fx = x - x0
    fy = y - y0
    fx = fx * fx * (3 - 2 * fx)
    fy = fy * fy * (3 - 2 * fy)
    xa, xb = x0 % px, (x0 + 1) % px
    ya, yb = y0 % py, (y0 + 1) % py
    a, b, c, d = lat[ya, xa], lat[ya, xb], lat[yb, xa], lat[yb, xb]
    return (a + (b - a) * fx) * (1 - fy) + (c + (d - c) * fx) * fy


def fbm(U, V, px, py, octaves, seed, gain=0.5, wu=None, wv=None):
    total = np.zeros_like(U)
    amp, norm = 1.0, 0.0
    for o in range(octaves):
        f = 2 ** o
        lat = lattice(px * f, py * f, seed + o * 101)
        x = U * px * f
        y = V * py * f
        if wu is not None:
            x = x + wu * px * f
            y = y + wv * py * f
        total += amp * sample(lat, x, y)
        norm += amp
        amp *= gain
    return total / norm


def worley(U, V, nx, ny, seed):
    r = rng(seed)
    pts = r.random((ny, nx, 2)).astype(F32)
    ids = r.random((ny, nx)).astype(F32)
    X, Y = U * nx, V * ny
    cx = np.floor(X).astype(np.int32)
    cy = np.floor(Y).astype(np.int32)
    F1 = np.full(U.shape, 9.0, F32)
    F2 = F1.copy()
    ID = np.zeros_like(U)
    for dy in (-1, 0, 1):
        for dx in (-1, 0, 1):
            gx, gy = cx + dx, cy + dy
            p = pts[gy % ny, gx % nx]
            d = np.sqrt((X - gx - p[..., 0]) ** 2 + (Y - gy - p[..., 1]) ** 2)
            closer = d < F1
            F2 = np.where(closer, F1, np.minimum(F2, d))
            ID = np.where(closer, ids[gy % ny, gx % nx], ID)
            F1 = np.where(closer, d, F1)
    return F1, F2, ID


def norm01(a, lo=1, hi=99):
    l, h = np.percentile(a, [lo, hi])
    return np.clip((a - l) / max(h - l, 1e-6), 0, 1).astype(F32)


def sstep(e0, e1, x):
    t = np.clip((x - e0) / (e1 - e0), 0, 1)
    return t * t * (3 - 2 * t)


def col(c):
    return np.array(c, F32)


def mix(a, b, t):
    t = t[..., None] if np.ndim(t) == 2 else t
    return a * (1 - t) + b * t


def normal_from_height(h, strength, wrap=True):
    if wrap:
        dx = (np.roll(h, -1, 1) - np.roll(h, 1, 1)) * 0.5
        dy = (np.roll(h, -1, 0) - np.roll(h, 1, 0)) * 0.5
    else:
        dx = np.gradient(h, axis=1)
        dy = np.gradient(h, axis=0)
    nx, ny = -dx * strength, -dy * strength
    nz = np.ones_like(h)
    l = np.sqrt(nx * nx + ny * ny + nz * nz)
    return np.stack([nx / l * 0.5 + 0.5, ny / l * 0.5 + 0.5, nz / l * 0.5 + 0.5], -1).astype(F32)


def save(name, arr, fmt="JPEG", noncolor=False):
    h, w = arr.shape[:2]
    if arr.ndim == 2:
        arr = np.stack([arr] * 3, -1)
    if arr.shape[2] == 3:
        arr = np.concatenate([arr, np.ones((h, w, 1), F32)], -1)
    arr = np.clip(np.nan_to_num(arr), 0, 1).astype(F32)
    ext = ".jpg" if fmt == "JPEG" else ".png"
    path = os.path.join(TEX, name + ext)
    img = bpy.data.images.new("__tmp_" + name, w, h, alpha=(fmt == "PNG"))
    img.pixels.foreach_set(arr.ravel())
    img.filepath_raw = path
    img.file_format = fmt
    try:
        img.save(quality=92)
    except TypeError:
        img.save()
    bpy.data.images.remove(img)
    return path


# ---------------------------------------------------------------- stamping
def stamp(dst_list, x0, y0, mask, vals_list, mode="over"):
    """Paste patch at integer (x0,y0) with wrap-around. mask HxW in 0..1."""
    H, W = dst_list[0].shape[:2]
    ph, pw = mask.shape
    for oy in (0, -H, H):
        for ox in (0, -W, W):
            sx, sy = x0 + ox, y0 + oy
            ax0, ay0 = max(sx, 0), max(sy, 0)
            ax1, ay1 = min(sx + pw, W), min(sy + ph, H)
            if ax0 >= ax1 or ay0 >= ay1:
                continue
            m = mask[ay0 - sy:ay1 - sy, ax0 - sx:ax1 - sx]
            for dst, val in zip(dst_list, vals_list):
                v = val[ay0 - sy:ay1 - sy, ax0 - sx:ax1 - sx]
                region = dst[ay0:ay1, ax0:ax1]
                mm = m[..., None] if region.ndim == 3 else m
                if mode == "max" and region.ndim == 2:
                    dst[ay0:ay1, ax0:ax1] = np.where(m > 0.5, np.maximum(region, v), region)
                else:
                    dst[ay0:ay1, ax0:ax1] = region * (1 - mm) + v * mm


def leaf_patch(L, W, angle, shape="lance", nveins=9, serr=0.0, px=1.0):
    """Rasterise one leaf. Returns (mask, a, b, wn, x0, y0) where base sits at patch origin offset."""
    R = int(L * 1.15) + 4
    ys, xs = np.mgrid[-R:R + 1, -R:R + 1].astype(F32)
    ca, sa = math.cos(angle), math.sin(angle)
    a = (xs * ca + ys * sa) / L
    b = (-xs * sa + ys * ca) / L
    if shape == "heart":
        # two rounded lobes behind the base + pointed tip
        lobe = np.sqrt((a - 0.22) ** 2 * 1.3 + (np.abs(b) - 0.17) ** 2) - 0.27
        tipw = np.where(a > 0.25, W * np.clip((1 - a) / 0.75, 0, 1) ** 0.85, W)
        body = np.abs(b) - tipw
        body = np.where((a > 0.2) & (a < 1.0), body, 9)
        sd = np.minimum(lobe * L, body * L)
        notch = (a < 0.05) & (np.abs(b) < 0.05 * (0.05 - a) * 20 + 0.004)
        sd = np.where(notch, 1.0, sd)
        wloc = np.maximum(tipw, 0.2)
    else:
        aa = np.clip(a, 0, 1)
        prof = np.clip(np.sin(np.pi * aa ** 0.8), 0, 1) ** (0.75 if shape == "lance" else 0.5)
        wloc = W * prof
        if serr > 0:
            wloc = wloc * (1 - serr + serr * np.abs(np.sin(aa * math.pi * 14)))
        sd = (np.abs(b) - wloc) * L
        sd = np.where((a < 0) | (a > 1), 9, sd)
    mask = np.clip(0.5 - sd / px, 0, 1)
    wn = np.clip(np.abs(b) / np.maximum(wloc, 1e-3), 0, 1)
    return mask, a, b, wn, R


def leaf_shade(a, b, wn, base, seed, nveins=9, glossy=False, damage=0.0):
    r = rng(seed)
    h = a.shape[0]
    n = sample(lattice(8, 8, seed), (a + 2) * 6, (b + 2) * 6)
    c = base * (0.85 + 0.3 * n)[..., None]
    # lighter towards the midrib, slightly yellow at the margin
    c = mix(c, c * col([1.25, 1.2, 0.9]), (1 - wn) ** 3 * 0.6)
    c = mix(c, col([0.55, 0.5, 0.12]) * (0.6 + 0.4 * n[..., None]), sstep(0.88, 1.0, wn) * damage)
    midrib = np.clip(1 - np.abs(b) / 0.006, 0, 1)
    phase = (a * nveins - wn * 1.6)
    d = np.abs((phase % 1.0) - 0.5)
    lat = np.clip(1 - (0.5 - d) / 0.06, 0, 1) * (1 - wn ** 4)
    vein = np.maximum(midrib, lat * 0.75)
    c = mix(c, c * col([1.35, 1.35, 0.9]), vein * 0.55)
    height = 0.35 * wn + 0.25 * midrib - 0.12 * lat + 0.05 * n
    return c, height


# ================================================================== TEXTURES
def tex_bark(S=1024):
    U, V = grid(S)
    fib = norm01(fbm(U, V, 40, 2, 5, 11))
    wu = fbm(U, V, 6, 2, 3, 16) * 0.08
    F1, F2, ID = worley(U + wu, V, 16, 2, 12)
    edge = F2 - F1
    cracks = sstep(0.0, 0.06, edge) * 0.8 + 0.2 * sstep(0.3, 0.6, fib)
    fine = norm01(fbm(U, V, 128, 16, 3, 13))
    h = 0.45 * fib + 0.4 * cracks + 0.15 * fine
    base = mix(col([0.33, 0.28, 0.22]), col([0.45, 0.40, 0.33]), ID)
    c = base * (0.75 + 0.45 * fib)[..., None] * (0.9 + 0.2 * fine)[..., None]
    c = mix(col([0.08, 0.065, 0.05]), c, cracks)
    lich_m = sstep(0.68, 0.74, norm01(fbm(U, V, 18, 12, 3, 14))) * sstep(0.45, 0.6, fine)
    c = mix(c, col([0.60, 0.62, 0.52]), lich_m * 0.6)
    moss_m = sstep(0.62, 0.8, norm01(fbm(U, V, 3, 4, 5, 15))) * (0.6 + 0.4 * fine)
    c = mix(c, col([0.20, 0.28, 0.08]) * (0.6 + 0.6 * fine)[..., None], moss_m)
    rough = 0.82 + 0.15 * (1 - cracks) * 0 + 0.12 * (1 - cracks) + moss_m * 0.05
    save("bark_col", c)
    save("bark_nrm", normal_from_height(h, 14), noncolor=True)
    save("bark_rgh", np.clip(rough, 0, 1), noncolor=True)


def tex_litter(S=1024, seed=21):
    U, V = grid(S)
    r = rng(seed)
    soil_n = norm01(fbm(U, V, 12, 12, 5, seed))
    soil = mix(col([0.11, 0.075, 0.05]), col([0.22, 0.15, 0.09]), soil_n)
    C = soil.copy()
    Hh = soil_n * 0.15
    R = np.full((S, S), 0.95, F32)
    pal = [col(x) for x in ([0.36, 0.22, 0.11], [0.46, 0.30, 0.14], [0.27, 0.17, 0.09],
                            [0.17, 0.11, 0.07], [0.55, 0.40, 0.18], [0.32, 0.28, 0.13],
                            [0.40, 0.18, 0.08], [0.24, 0.22, 0.10])]
    # twigs first
    for i in range(70):
        L = r.uniform(40, 140)
        m, a, b, wn, Rr = leaf_patch(L, 0.025, r.uniform(0, 6.283), "lance", px=1.2)
        tc = col([0.20, 0.13, 0.08]) * r.uniform(0.7, 1.2)
        tv = np.broadcast_to(tc, m.shape + (3,)).copy()
        th = np.full(m.shape, 0.35, F32)
        stamp([C, Hh], int(r.uniform(0, S)) - Rr, int(r.uniform(0, S)) - Rr, m, [tv, th])
    N = 2200
    for i in range(N):
        L = r.uniform(18, 52)
        shape = "lance" if r.random() < 0.7 else "round"
        m, a, b, wn, Rr = leaf_patch(L, r.uniform(0.18, 0.38), r.uniform(0, 6.283), shape, px=1.0)
        base = pal[r.integers(len(pal))] * r.uniform(0.75, 1.2)
        c, h = leaf_shade(a, b, wn, base, int(r.integers(1 << 30)), nveins=r.integers(5, 10), damage=0.6)
        level = 0.25 + 0.6 * i / N
        h = level + h * 0.25
        rr = np.full(m.shape, r.uniform(0.75, 0.95), F32)
        stamp([C, Hh, R], int(r.uniform(0, S)) - Rr, int(r.uniform(0, S)) - Rr, m, [c, h, rr])
    ao = sstep(0.0, 0.8, Hh)
    C = C * (0.55 + 0.45 * ao)[..., None]
    save("ground_litter_col", C)
    save("ground_litter_nrm", normal_from_height(Hh, 6), noncolor=True)


def tex_moss(S=1024):
    U, V = grid(S)
    F1, F2, ID = worley(U, V, 22, 22, 31)
    clump = 1 - np.clip(F1 * 1.4, 0, 1)
    fine = norm01(fbm(U, V, 128, 128, 3, 32))
    mid = norm01(fbm(U, V, 10, 10, 5, 33))
    h = 0.55 * clump + 0.3 * fine + 0.15 * mid
    c = mix(col([0.06, 0.11, 0.03]), col([0.24, 0.36, 0.08]), sstep(0.15, 0.9, h))
    c = mix(c, col([0.45, 0.50, 0.16]), sstep(0.72, 0.95, h) * 0.7)
    c = mix(c, c * col([1.15, 0.95, 0.7]), ID[..., None] * 0.35)
    c = c * (0.75 + 0.4 * mid)[..., None]
    save("ground_moss_col", c)
    save("ground_moss_nrm", normal_from_height(h, 10), noncolor=True)


def tex_rock(S=1024):
    U, V = grid(S)
    big = norm01(fbm(U, V, 4, 4, 6, 41))
    wu = fbm(U, V, 5, 5, 4, 47) - 0.5
    wv = fbm(U, V, 5, 5, 4, 48) - 0.5
    F1, F2, ID = worley(U + wu * 0.25, V + wv * 0.25, 4, 4, 42)
    cr = sstep(0.0, 0.035, F2 - F1)
    strata = norm01(fbm(U, V, 2, 24, 4, 43))
    fine = norm01(fbm(U, V, 64, 64, 4, 44))
    h = 0.5 * big + 0.2 * fine + 0.2 * cr + 0.1 * strata
    c = mix(col([0.30, 0.29, 0.27]), col([0.50, 0.48, 0.44]), big * 0.7 + strata * 0.3)
    c = c * (0.85 + 0.3 * fine)[..., None] * (0.94 + 0.12 * ID)[..., None]
    c = mix(col([0.08, 0.075, 0.07]), c, 0.35 + 0.65 * cr)
    lich = sstep(0.74, 0.8, norm01(fbm(U, V, 40, 40, 2, 45))) * sstep(0.4, 0.7, fine)
    c = mix(c, col([0.72, 0.70, 0.55]), lich * 0.6)
    moss = sstep(0.55, 0.8, norm01(fbm(U, V, 3, 3, 5, 46)))
    c = mix(c, col([0.16, 0.24, 0.06]) * (0.6 + 0.6 * fine)[..., None], moss * 0.85)
    rough = 0.62 + 0.25 * fine + 0.12 * moss
    save("rock_col", c)
    save("rock_nrm", normal_from_height(h, 9), noncolor=True)
    save("rock_rgh", np.clip(rough, 0, 1), noncolor=True)


def tex_mud(S=1024):
    U, V = grid(S)
    n = norm01(fbm(U, V, 6, 6, 6, 51))
    fine = norm01(fbm(U, V, 48, 48, 4, 52))
    puddle = sstep(0.62, 0.68, n)
    h = (0.6 * n + 0.4 * fine) * (1 - puddle) + puddle * 0.66
    c = mix(col([0.16, 0.11, 0.075]), col([0.28, 0.20, 0.13]), fine)
    c = c * (0.8 + 0.3 * n)[..., None]
    c = mix(c, col([0.06, 0.05, 0.04]), puddle * 0.85)
    rough = np.clip(0.75 + 0.2 * fine - puddle * 0.72, 0.03, 1)
    rgba = np.concatenate([c, rough[..., None]], -1)
    save("ground_mud_col", rgba, fmt="PNG")  # alpha = roughness
    save("ground_mud_nrm", normal_from_height(h, 6), noncolor=True)


def tex_water(S=1024):
    U, V = grid(S)
    h = norm01(fbm(U, V, 6, 6, 6, 61, gain=0.55)) + 0.35 * norm01(fbm(U, V, 24, 24, 3, 62))
    save("water_nrm", normal_from_height(h, 7), noncolor=True)


# ---------------------------------------------------------------- leaf atlas
def tex_leaf_atlas(S=2048):
    half = S // 2
    C = np.zeros((S, S, 3), F32) + col([0.13, 0.22, 0.06])
    A = np.zeros((S, S), F32)
    Hh = np.zeros((S, S), F32)
    r = rng(71)
    greens = [col(x) for x in ([0.12, 0.27, 0.05], [0.18, 0.34, 0.07], [0.09, 0.20, 0.04],
                               [0.22, 0.38, 0.09], [0.15, 0.30, 0.10])]

    def draw(x, y, L, W, ang, shape, base, nveins, serr=0.0, damage=0.25, cell=None):
        m, a, b, wn, R = leaf_patch(L, W, ang, shape, serr=serr)
        c, h = leaf_shade(a, b, wn, base, int(r.integers(1 << 30)), nveins=nveins, damage=damage)
        x0, y0 = int(x) - R, int(y) - R
        # clip to the cell so nothing wraps across the atlas
        cx0, cy0, cx1, cy1 = cell
        ax0, ay0 = max(x0, cx0), max(y0, cy0)
        ax1, ay1 = min(x0 + m.shape[1], cx1), min(y0 + m.shape[0], cy1)
        if ax0 >= ax1 or ay0 >= ay1:
            return
        sl = (slice(ay0 - y0, ay1 - y0), slice(ax0 - x0, ax1 - x0))
        mm = m[sl]
        C[ay0:ay1, ax0:ax1] = C[ay0:ay1, ax0:ax1] * (1 - mm[..., None]) + c[sl] * mm[..., None]
        Hh[ay0:ay1, ax0:ax1] = Hh[ay0:ay1, ax0:ax1] * (1 - mm) + h[sl] * mm
        A[ay0:ay1, ax0:ax1] = np.maximum(A[ay0:ay1, ax0:ax1], mm)

    def stem(points, width, colr, cell):
        for (xa, ya), (xb, yb) in zip(points[:-1], points[1:]):
            L = math.hypot(xb - xa, yb - ya)
            ang = math.atan2(yb - ya, xb - xa)
            m, a, b, wn, R = leaf_patch(L * 1.02, width / L, ang, "round", px=1.0)
            m = np.where((a >= -0.02) & (a <= 1.02) & (np.abs(b) * L <= width), 1.0, 0.0).astype(F32)
            x0, y0 = int(xa) - R, int(ya) - R
            cx0, cy0, cx1, cy1 = cell
            ax0, ay0 = max(x0, cx0), max(y0, cy0)
            ax1, ay1 = min(x0 + m.shape[1], cx1), min(y0 + m.shape[0], cy1)
            if ax0 >= ax1 or ay0 >= ay1:
                continue
            sl = (slice(ay0 - y0, ay1 - y0), slice(ax0 - x0, ax1 - x0))
            mm = m[sl]
            C[ay0:ay1, ax0:ax1] = C[ay0:ay1, ax0:ax1] * (1 - mm[..., None]) + colr * mm[..., None]
            Hh[ay0:ay1, ax0:ax1] = np.maximum(Hh[ay0:ay1, ax0:ax1], mm * 0.5)
            A[ay0:ay1, ax0:ax1] = np.maximum(A[ay0:ay1, ax0:ax1], mm)

    # Q0 (bottom-left): leafy branchlet for canopies and bushes
    cell = (0, 0, half, half)
    # several twigs fanning out from the bottom centre so the card reads as a dense spray
    for tw, spread in enumerate((-0.75, -0.38, 0.0, 0.38, 0.75)):
        ang0 = math.pi / 2 + spread
        length = half * (0.6 if tw in (1, 2, 3) else 0.42)
        bx, by = half * 0.5, 30
        pts = []
        for t in np.linspace(0, 1, 12):
            bend = spread * 0.35 * t
            pts.append((bx + math.cos(ang0 + bend) * length * t, by + math.sin(ang0 + bend) * length * t))
        stem(pts, 5, col([0.22, 0.17, 0.09]), cell)
        nleaf = 9
        for i in range(nleaf):
            t = 0.25 + 0.75 * i / (nleaf - 1)
            px_, py_ = pts[min(int(t * 11), 11)]
            side = 1 if i % 2 == 0 else -1
            ang = ang0 + side * r.uniform(0.6, 1.0)
            L = r.uniform(120, 175) * (1.1 - 0.3 * t)
            draw(px_, py_, L, r.uniform(0.3, 0.38), ang, "lance", greens[r.integers(5)] * r.uniform(0.8, 1.15), 8, cell=cell)
        draw(pts[-1][0], pts[-1][1], 150, 0.32, ang0 + r.uniform(-0.2, 0.2), "lance", greens[r.integers(5)], 8, cell=cell)

    # Q1 (bottom-right): big heart-shaped leaf (understorey)
    cell = (half, 0, S, half)
    draw(half + half * 0.5, half * 0.1, half * 0.78, 0.44, math.pi / 2, "heart", col([0.13, 0.32, 0.07]), 8, damage=0.35, cell=cell)

    # Q2 (top-left): fern frond
    cell = (0, half, half, S)
    pts = [(half * 0.5 + 25 * math.sin(t * 1.5), half + 15 + t * (half - 40)) for t in np.linspace(0, 1, 30)]
    stem(pts, 5, col([0.20, 0.26, 0.08]), cell)
    npin = 24
    for i in range(npin):
        t = 0.05 + 0.93 * i / (npin - 1)
        k = min(int(t * 29), 29)
        px_, py_ = pts[k]
        Lp = (half * 0.40) * (1 - t) ** 0.8 * (0.55 + 0.45 * math.sin(math.pi * min(1, t * 1.6)))
        for side in (1, -1):
            ang = math.pi / 2 + side * 1.15
            draw(px_, py_, max(Lp, 18), 0.10, ang, "lance", col([0.14, 0.32, 0.07]) * r.uniform(0.85, 1.15), 10, serr=0.3, damage=0.15, cell=cell)

    # Q3 (top-right): palm frond
    cell = (half, half, S, S)
    pts = [(half + half * 0.5, half + 10 + t * (half - 25)) for t in np.linspace(0, 1, 30)]
    stem(pts, 9, col([0.32, 0.32, 0.12]), cell)
    nl = 28
    for i in range(nl):
        t = 0.03 + 0.95 * i / (nl - 1)
        k = min(int(t * 29), 29)
        px_, py_ = pts[k]
        Lp = (half * 0.47) * (math.sin(math.pi * min(1.0, 0.2 + t * 0.85)) ** 0.7) * (1 - 0.35 * t)
        for side in (1, -1):
            ang = math.pi / 2 + side * r.uniform(0.6, 0.72)
            draw(px_, py_, max(Lp, 25), 0.032, ang, "lance", col([0.20, 0.36, 0.08]) * r.uniform(0.85, 1.15), 6, damage=0.6, cell=cell)

    rgba = np.concatenate([C, A[..., None]], -1)
    save("leaf_atlas_col", rgba, fmt="PNG")
    save("leaf_atlas_nrm", normal_from_height(Hh, 5, wrap=False), noncolor=True)


# ---------------------------------------------------------------- feathers
def tex_feather_body(S=512):
    U, V = grid(S)
    nx, ny = 10, 14
    X, Y = U * nx, V * ny
    row = np.floor(Y)
    X2 = X + (row % 2) * 0.5
    fx = (X2 % 1.0) - 0.5
    fy = (Y % 1.0)
    # rounded scale whose tip points down (-v): distance from scale centre
    d = np.sqrt(fx ** 2 * 1.4 + (fy - 0.75) ** 2 * 0.6)
    rim = sstep(0.42, 0.56, d)
    barbs = 0.5 + 0.5 * np.sin((fx * 40 + fy * 8))
    n = norm01(fbm(U, V, 16, 16, 3, 81))
    val = (0.88 - 0.35 * rim) * (0.92 + 0.08 * barbs) * (0.9 + 0.2 * n)
    h = 1 - rim * 0.8 + barbs * 0.05
    save("feather_body_col", val)
    save("feather_body_nrm", normal_from_height(h, 3.5), noncolor=True)


def tex_feather_wing(S=1024):
    # u = span (0 shoulder -> 1 tip), v = chord (0 leading edge -> 1 trailing edge tip)
    U, V = grid(S)
    red = col([0.72, 0.06, 0.04])
    yel = col([0.95, 0.72, 0.08])
    grn = col([0.10, 0.45, 0.22])
    blu = col([0.05, 0.22, 0.75])
    dblu = col([0.03, 0.09, 0.35])
    n = norm01(fbm(U, V, 12, 12, 4, 91))
    # covert rows (scales) on the leading 45 %
    X, Y = U * 22, V * 9
    rowi = np.floor(Y)
    X2 = X + (rowi % 2) * 0.5
    fx = (X2 % 1) - 0.5
    fy = Y % 1
    d = np.sqrt(fx ** 2 * 1.3 + (fy - 0.3) ** 2 * 0.5)
    scale_rim = sstep(0.38, 0.55, d)
    # flight feathers on the trailing part: long strips with a rachis
    nf = 16
    fu = U * nf
    fi = np.floor(fu)
    fl = fu - fi
    rachis = np.clip(1 - np.abs(fl - 0.5) / 0.025, 0, 1)
    split = sstep(0.0, 0.06, np.minimum(fl, 1 - fl))
    flight_zone = sstep(0.42, 0.48, V)
    cov = mix(red, yel, sstep(0.18, 0.3, V) * sstep(0.05, 0.25, U))
    cov = mix(cov, grn, sstep(0.3, 0.42, V))
    fl_col = mix(blu, dblu, sstep(0.55, 1.0, V) * 0.6 + 0.3 * (U > 0.6))
    c = mix(cov * (0.9 - 0.35 * scale_rim)[..., None], fl_col, flight_zone)
    c = mix(c, c * 0.35, (1 - split) * flight_zone)
    c = mix(c, c * 1.6 + 0.05, rachis * flight_zone * 0.6)
    c = c * (0.88 + 0.24 * n)[..., None]
    # rounded feather tips along the trailing edge
    tip = 0.93 - 0.09 * (np.abs(fl - 0.5) * 2) ** 2 - 0.08 * U
    alpha = np.clip((tip - V) * S * 0.7, 0, 1)
    alpha = np.where(V < 0.5, 1.0, alpha)
    h = (1 - scale_rim * 0.7) * (1 - flight_zone) + flight_zone * (0.6 + 0.3 * rachis - 0.5 * (1 - split))
    save("feather_wing_col", np.concatenate([c, alpha[..., None]], -1), fmt="PNG")
    save("feather_wing_nrm", normal_from_height(h, 4), noncolor=True)


def tex_gold(S=512):
    U, V = grid(S)
    n = norm01(fbm(U, V, 8, 8, 5, 101))
    c = mix(col([0.75, 0.52, 0.12]), col([1.0, 0.84, 0.35]), n)
    save("gold_col", c)
    save("gold_nrm", normal_from_height(n, 3), noncolor=True)


def run_all():
    import time
    for f in (tex_bark, tex_litter, tex_moss, tex_rock, tex_mud, tex_water,
              tex_leaf_atlas, tex_feather_body, tex_feather_wing, tex_gold):
        t = time.time()
        f()
        print(f.__name__, "%.1fs" % (time.time() - t))
