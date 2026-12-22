# Jungle terrain: hills, lake, river gorge, plateau with waterfall, mountain rim.
# Exports terrain.glb (COLOR_0 = moss/mud/rock splat weights), terrain_height.bin, world.json
import bpy, numpy as np, math, os, json, sys, importlib

sys.path.insert(0, r"C:\Users\Chandra.Ramadhan\Documents\playground\3d-game\blender")
import common, texgen
importlib.reload(common)
importlib.reload(texgen)
from common import make_material, clear_collection, export_glb, OUT
from texgen import fbm, sstep

F32 = np.float32
SIZE = 800.0
N = 321
HALF = SIZE / 2
PLATEAU_H = 32.0

LAKE_C = np.array([20.0, -10.0])
LAKE_R = 72.0
PLAT_C = np.array([40.0, 155.0])
PLAT_R = 88.0
RIVER_IN = [(-420, 80), (-300, 110), (-200, 60), (-110, 22), (-40, 2), (20, -10)]
RIVER_OUT = [(20, -10), (85, -55), (150, -120), (240, -168), (330, -200), (420, -215)]


def catmull(pts, per=24):
    P = [np.array(p, F32) for p in pts]
    P = [P[0] * 2 - P[1]] + P + [P[-1] * 2 - P[-2]]
    out = []
    for i in range(1, len(P) - 2):
        p0, p1, p2, p3 = P[i - 1], P[i], P[i + 1], P[i + 2]
        for k in range(per):
            t = k / per
            out.append(0.5 * ((2 * p1) + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t +
                              (-p0 + 3 * p1 - 3 * p2 + p3) * t ** 3))
    out.append(P[-2])
    return np.array(out, F32)


def dist_to_polyline(X, Y, pl):
    d = np.full(X.shape, 1e9, F32)
    for a, b in zip(pl[:-1], pl[1:]):
        ab = b - a
        l2 = max(float(ab @ ab), 1e-6)
        t = np.clip(((X - a[0]) * ab[0] + (Y - a[1]) * ab[1]) / l2, 0, 1)
        px, py = a[0] + ab[0] * t, a[1] + ab[1] * t
        d = np.minimum(d, np.sqrt((X - px) ** 2 + (Y - py) ** 2))
    return d


def heightfield():
    xs = np.linspace(-HALF, HALF, N, dtype=F32)
    X, Y = np.meshgrid(xs, xs)  # [j, i] -> (x = xs[i], y = xs[j])
    U, V = (X + HALF) / SIZE, (Y + HALF) / SIZE
    hills = fbm(U, V, 6, 6, 6, 501, gain=0.5)
    h = 6.0 + (hills - 0.5) * 22
    h = 2.0 + np.logaddexp(0, (h - 2.0) * 1.5) / 1.5  # soft floor keeps dry land above water
    detail = fbm(U, V, 40, 40, 3, 502) - 0.5
    h += detail * 2.0
    # mountain rim (rounded square)
    rim = (np.abs(X) ** 4 + np.abs(Y) ** 4) ** 0.25
    ridged = np.zeros_like(X)
    amp = 1.0
    for o in range(5):
        n = fbm(U, V, 8 * 2 ** o, 8 * 2 ** o, 1, 510 + o)
        ridged += amp * (1 - np.abs(2 * n - 1)) ** 2
        amp *= 0.5
    rim_m = sstep(270, 390, rim)
    h += rim_m * (35 + 65 * ridged)
    # plateau with steep cliffs
    ang = np.arctan2(Y - PLAT_C[1], X - PLAT_C[0])
    pr = PLAT_R * (1 + 0.12 * np.sin(ang * 3 + 1.0) + 0.06 * np.sin(ang * 7 + 2.0))
    dp = np.sqrt((X - PLAT_C[0]) ** 2 + (Y - PLAT_C[1]) ** 2)
    plat_m = 1 - sstep(pr - 3, pr + 7, dp)
    plat_top = PLATEAU_H + (fbm(U, V, 20, 20, 3, 520) - 0.5) * 5
    h = h * (1 - plat_m) + np.maximum(h, plat_top) * plat_m
    # lake bowl
    al = np.arctan2(Y - LAKE_C[1], X - LAKE_C[0])
    lr = LAKE_R * (1 + 0.1 * np.sin(al * 2 + 0.5) + 0.07 * np.sin(al * 5 + 1.3))
    dl = np.sqrt((X - LAKE_C[0]) ** 2 + (Y - LAKE_C[1]) ** 2) / lr
    lake_bed = -7 * (1 - np.clip(dl, 0, 1) ** 2) - 1.5
    lw = sstep(0.82, 1.35, dl)
    h = np.minimum(h, lake_bed * (1 - lw) + h * lw + (1 - lw) * 0)
    # rivers
    rin, rout = catmull(RIVER_IN), catmull(RIVER_OUT)
    fade = 1 - sstep(330, 385, rim)
    for pl, hw in ((rin, 9.0), (rout, 11.0)):
        d = dist_to_polyline(X, Y, pl) + (1 - fade) * 60
        wob = (fbm(U, V, 30, 30, 2, 530) - 0.5) * 6
        bed = -3.2 + sstep(0, hw, d) * 2.0
        bank = sstep(hw + wob, hw + 26 + wob, d)
        carve = bed * (1 - bank) + h * bank
        h = np.minimum(h, carve)
    # plateau stream channel + waterfall lip
    toward = (LAKE_C - PLAT_C) / np.linalg.norm(LAKE_C - PLAT_C)
    lip_ang = math.atan2(toward[1], toward[0])
    lip_r = PLAT_R * (1 + 0.12 * math.sin(lip_ang * 3 + 1.0) + 0.06 * math.sin(lip_ang * 7 + 2.0))
    lip = PLAT_C + toward * (lip_r - 2.0)
    stream = catmull([(PLAT_C[0] + 30, PLAT_C[1] + 50), (PLAT_C[0] - 15, PLAT_C[1] + 15),
                      (PLAT_C[0] + 5, PLAT_C[1] - 30), tuple(lip)], per=20)
    ds = dist_to_polyline(X, Y, stream)
    ch = sstep(3.0, 9.0, ds)
    h = np.where(plat_m > 0.5, np.minimum(h, (PLATEAU_H - 3.0) * (1 - ch) + h * ch), h)
    return X, Y, h, dict(lip=lip, stream=stream, plat_m=plat_m, rin=rin, rout=rout)


def splat(X, Y, h, plat_m):
    step = SIZE / (N - 1)
    gy, gx = np.gradient(h, step)
    slope = np.sqrt(gx * gx + gy * gy)
    U, V = (X + HALF) / SIZE, (Y + HALF) / SIZE
    rock = sstep(1.15, 1.7, slope)
    rock = np.maximum(rock, sstep(130, 160, h) * 0.6)
    mud = (1 - sstep(0.6, 2.2, h)) * (1 - rock)
    mud = np.maximum(mud, (1 - sstep(PLATEAU_H - 2.6, PLATEAU_H - 1.2, h)) * sstep(PLATEAU_H - 6, PLATEAU_H - 4, h) * 0.9 * sstep(0.6, 0.9, plat_m))
    patches = sstep(0.42, 0.62, fbm(U, V, 14, 14, 4, 540))
    moss = patches * (1 - rock) * (1 - mud) * (1 - sstep(0.4, 0.8, slope) * 0.6)
    # forested mountain flanks: mossy rather than bare
    moss = np.maximum(moss, sstep(25, 60, h) * (1 - rock) * (0.55 + 0.45 * patches))
    return np.stack([moss, mud, rock], -1).astype(F32), slope


def build(export=True):
    col = clear_collection("Terrain")
    X, Y, h, info = heightfield()
    w, slope = splat(X, Y, h, info["plat_m"])
    verts = np.stack([X.ravel(), Y.ravel(), h.ravel()], -1)
    faces = []
    for j in range(N - 1):
        for i in range(N - 1):
            a = j * N + i
            faces.append((a, a + 1, a + N + 1, a + N))
    me = bpy.data.meshes.new("terrain")
    me.from_pydata(verts.tolist(), [], faces)
    me.update()
    uvl = me.uv_layers.new(name="UVMap")
    lv = np.empty(len(me.loops), np.int32)
    me.loops.foreach_get("vertex_index", lv)
    uvs = np.stack([(verts[lv, 0] + HALF) / 8.0, (verts[lv, 1] + HALF) / 8.0], -1)
    uvl.data.foreach_set("uv", uvs.ravel().astype(F32))
    ca = me.color_attributes.new("splat", "BYTE_COLOR", "POINT")
    rgba = np.concatenate([w.reshape(-1, 3), np.ones((N * N, 1), F32)], -1)
    ca.data.foreach_set("color", rgba.ravel())
    me.color_attributes.active_color = ca
    me.polygons.foreach_set("use_smooth", np.ones(len(me.polygons), bool))
    mat = make_material("terrain", "ground_litter_col.jpg", "ground_litter_nrm.jpg", roughness=0.9)
    me.materials.append(mat)
    me.update()
    ob = bpy.data.objects.new("terrain", me)
    col.objects.link(ob)

    lip = info["lip"]
    stream = info["stream"]
    # waterfall foot: walk from the lip toward the lake until we hit water level
    toward = (LAKE_C - PLAT_C) / np.linalg.norm(LAKE_C - PLAT_C)
    step = SIZE / (N - 1)

    def hat(x, y):
        i = int(round((x + HALF) / step))
        j = int(round((y + HALF) / step))
        return float(h[min(max(j, 0), N - 1), min(max(i, 0), N - 1)])

    foot = lip.copy()
    for k in range(200):
        foot = foot + toward * 0.5
        if hat(*foot) < -0.5:
            break
    # spawn high above the lake shore, facing the waterfall
    to3 = lambda x, y, z: [round(float(x), 2), round(float(z), 2), round(float(-y), 2)]
    meta = {
        "size": SIZE, "n": N, "waterLevel": 0.0, "plateauWater": PLATEAU_H - 1.8,
        "lake": {"center": to3(LAKE_C[0], LAKE_C[1], 0), "radius": LAKE_R},
        "waterfall": {"top": to3(lip[0], lip[1], PLATEAU_H - 1.8), "bottom": to3(foot[0], foot[1], 0.0)},
        "stream": [to3(p[0], p[1], PLATEAU_H - 1.8) for p in stream[::3]],
        "riverIn": [to3(p[0], p[1], 0) for p in info["rin"][::4]],
        "riverOut": [to3(p[0], p[1], 0) for p in info["rout"][::4]],
        "spawn": to3(-60, -110, max(hat(-60, -110), 0) + 25),
        "heightMin": float(h.min()), "heightMax": float(h.max()),
    }
    print(json.dumps({k: meta[k] for k in ("waterfall", "spawn", "heightMin", "heightMax")}))
    if export:
        export_glb([ob], "terrain.glb")
        # height grid in three.js orientation: row r = z ascending (z = -y), col = x ascending
        np.flipud(h).astype("<f4").tofile(os.path.join(OUT, "terrain_height.bin"))
        with open(os.path.join(OUT, "world.json"), "w") as f:
            json.dump(meta, f, indent=1)
    return ob
