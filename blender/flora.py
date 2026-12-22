# Jungle flora + rocks. Run inside Blender: runpy.run_path(this)["build"]()
import bpy, bmesh, math, random, sys, importlib
from mathutils import Vector, noise

sys.path.insert(0, r"C:\Users\Chandra.Ramadhan\Documents\playground\3d-game\blender")
import common
importlib.reload(common)
from common import Geo, tube, strip, card, make_material, clear_collection, export_glb

UP = Vector((0, 0, 1))
Q_CLUSTER = (0.005, 0.0, 0.495, 0.495)
Q_HEART = (0.505, 0.0, 0.995, 0.495)
Q_FERN = (0.005, 0.505, 0.495, 0.995)
Q_PALM = (0.505, 0.505, 0.995, 0.995)


def mats():
    return {
        "bark": make_material("bark", "bark_col.jpg", "bark_nrm.jpg", "bark_rgh.jpg", nrm_strength=1.4),
        "leaf": make_material("leaves", "leaf_atlas_col.png", "leaf_atlas_nrm.jpg", alpha=True,
                              roughness=0.5, double_sided=True),
        "stem": make_material("stem_green", color=(0.16, 0.30, 0.06, 1), roughness=0.55),
        "rock": make_material("rock", "rock_col.jpg", "rock_nrm.jpg", "rock_rgh.jpg", nrm_strength=1.3),
    }


def rand_dir(R, around, spread):
    v = Vector((R.gauss(0, 1), R.gauss(0, 1), R.gauss(0, 1))).normalized()
    return (Vector(around).normalized() + v * spread).normalized()


def perp(R, d):
    s = d.cross(Vector((R.uniform(-1, 1), R.uniform(-1, 1), R.uniform(-1, 1))))
    return s.normalized() if s.length > 1e-4 else d.orthogonal().normalized()


def canopy_normal(center, squash=1.6, up=0.45):
    def fn(x):
        d = Vector(x) - center
        d.z *= squash
        return (d.normalized() + UP * up).normalized()
    return fn


def leaf_clump(geo, R, center, radius, count, Lrange, nfn, outward, mat_index=1):
    for _ in range(count):
        d = rand_dir(R, outward + UP * 0.6, 0.9)
        base = center + rand_dir(R, d, 1.2) * radius * R.uniform(0.0, 0.5)
        L = R.uniform(*Lrange)
        card(geo, base, d, perp(R, d), L, L * 0.95, Q_CLUSTER, droop=0.0, rows=2,
             fold=0.0, mat_index=mat_index, normal_fn=nfn)


def path_between(a, b, n, R, wobble, upbend=0.0):
    pts = []
    for i in range(n):
        t = i / (n - 1)
        p = a.lerp(b, t)
        p += Vector((R.gauss(0, 1), R.gauss(0, 1), R.gauss(0, 1))) * wobble * t * (1 - t) * 2
        p.z += upbend * math.sin(t * math.pi * 0.5) * (b - a).length * 0.15
        pts.append(p)
    return pts


def branch(geo, R, start, direction, length, r0, depth, leaves, opts):
    end = start + direction * length
    pts = path_between(start, end, 7, R, length * 0.08, upbend=opts.get("upbend", 0.3))
    radii = [r0 * (1 - 0.7 * i / 6) for i in range(7)]
    tube(geo, pts, radii, segs=max(5, int(10 * r0 / 0.4)), tex_m=1.5)
    tips = []
    if depth > 0:
        for k in range(R.randint(2, 3)):
            t = R.uniform(0.45, 0.85)
            idx = int(t * 6)
            d = (direction + Vector((R.uniform(-1, 1), R.uniform(-1, 1), R.uniform(0.0, 0.9)))).normalized()
            tips += branch(geo, R, pts[idx], d, length * R.uniform(0.45, 0.65), radii[idx] * 0.6, depth - 1, leaves, opts)
    tips.append((pts[-1], direction))
    return tips


def giant_tree(name, seed, M, col):
    R = random.Random(seed)
    geo = Geo()
    H = R.uniform(25, 31)
    n = 34
    lean = Vector((R.uniform(-1, 1), R.uniform(-1, 1), 0)) * 0.05
    pts = []
    for i in range(n):
        t = i / (n - 1)
        z = -1.5 + t * (H + 1.5)
        wob = Vector((noise.noise(Vector((t * 3, seed, 0.3))), noise.noise(Vector((seed, t * 3, 0.7))), 0)) * 0.7
        pts.append(Vector((0, 0, z)) + lean * max(z, 0) ** 2 / H + wob * t)
    radii = [0.95 * (1 - 0.55 * i / (n - 1)) for i in range(n)]
    fins = [(R.uniform(0, 2 * math.pi), R.uniform(0.6, 1.0)) for _ in range(R.randint(5, 7))]

    def rf(i, th, p):
        b = 3.2 * math.exp(-max(p.z + 0.3, 0) / 2.0)
        f = 0.0
        for a, s in fins:
            d = math.atan2(math.sin(th - a), math.cos(th - a))
            f += s * math.exp(-(d / 0.13) ** 2)
        return 1 + b * f + 0.25 * math.exp(-max(p.z, 0) / 1.2)

    tube(geo, pts, radii, segs=56, tex_m=2.5, radial_fn=rf)
    crown_c = pts[-1] + Vector((0, 0, 2.0))
    nfn = canopy_normal(crown_c, squash=2.2)
    tips = []
    nb = R.randint(5, 7)
    for k in range(nb):
        t = R.uniform(0.72, 0.95)
        idx = int(t * (n - 1))
        az = 2 * math.pi * k / nb + R.uniform(-0.3, 0.3)
        d = Vector((math.cos(az), math.sin(az), R.uniform(0.35, 0.75))).normalized()
        tips += branch(geo, R, pts[idx], d, R.uniform(6.5, 9.5), radii[idx] * 0.55, 2, True, {"upbend": 0.4})
    for (tp, td) in tips:
        out = Vector((td.x, td.y, 0)).normalized() if Vector((td.x, td.y, 0)).length > 0.05 else UP
        leaf_clump(geo, R, tp + UP * 0.5, 2.6, R.randint(13, 17), (2.8, 3.8), nfn, out)
    leaf_clump(geo, R, crown_c, 3.2, 18, (3.0, 3.8), nfn, UP)
    # hanging lianas
    for _ in range(R.randint(3, 5)):
        tp, td = R.choice(tips)
        s = tp - td * R.uniform(1.0, 3.0)
        e = Vector((s.x + R.uniform(-2, 2), s.y + R.uniform(-2, 2), R.uniform(-0.5, s.z * 0.35)))
        lp = []
        for i in range(14):
            t = i / 13
            p = s.lerp(e, t)
            p.z -= math.sin(t * math.pi) * 1.5
            p.x += math.sin(t * 9 + seed) * 0.15
            lp.append(p)
        tube(geo, lp, [0.06 - 0.02 * i / 13 for i in range(14)], segs=5, tex_m=0.6)
    return geo.build(name, [M["bark"], M["leaf"]], col)


def mid_tree(name, seed, M, col):
    R = random.Random(seed)
    geo = Geo()
    H = R.uniform(11, 15)
    n = 14
    lean = Vector((R.uniform(-1, 1), R.uniform(-1, 1), 0)) * 0.1
    pts = [Vector((0, 0, -0.8 + i / (n - 1) * (H + 0.8))) + lean * (i / (n - 1)) ** 2 * H * 0.3 +
           Vector((noise.noise(Vector((i * 0.3, seed, 0))), noise.noise(Vector((seed, i * 0.3, 0))), 0)) * 0.3
           for i in range(n)]
    radii = [0.34 * (1 - 0.6 * i / (n - 1)) for i in range(n)]
    tube(geo, pts, radii, segs=12, tex_m=1.2,
         radial_fn=lambda i, th, p: 1 + 0.8 * math.exp(-max(p.z + 0.3, 0) / 0.6))
    crown_c = pts[-1] - UP * 1.5
    nfn = canopy_normal(crown_c, squash=1.2)
    tips = []
    nb = R.randint(6, 8)
    for k in range(nb):
        t = R.uniform(0.5, 0.92)
        idx = int(t * (n - 1))
        az = 2 * math.pi * k / nb + R.uniform(-0.4, 0.4)
        d = Vector((math.cos(az), math.sin(az), R.uniform(0.6, 1.3))).normalized()
        tips += branch(geo, R, pts[idx], d, R.uniform(3.0, 4.8), radii[idx] * 0.55, 1, True, {"upbend": 0.2})
    for (tp, td) in tips:
        out = Vector((td.x, td.y, 0.3)).normalized()
        leaf_clump(geo, R, tp, 1.8, R.randint(10, 13), (2.0, 2.8), nfn, out)
    leaf_clump(geo, R, pts[-1], 2.0, 14, (2.2, 2.8), nfn, UP)
    return geo.build(name, [M["bark"], M["leaf"]], col)


def canopy_tree(name, seed, M, col):
    """Cheap crown-heavy tree used to fill the jungle canopy between the hero trees."""
    R = random.Random(seed)
    geo = Geo()
    H = R.uniform(9, 13)
    n = 8
    pts = [Vector((0, 0, -0.6 + i / (n - 1) * (H + 0.6))) +
           Vector((noise.noise(Vector((i * 0.3, seed, 0))), noise.noise(Vector((seed, i * 0.3, 0))), 0)) * 0.4
           for i in range(n)]
    radii = [0.3 * (1 - 0.55 * i / (n - 1)) for i in range(n)]
    tube(geo, pts, radii, segs=8, tex_m=1.2, radial_fn=lambda i, th, p: 1 + 0.7 * math.exp(-max(p.z + 0.3, 0) / 0.6))
    top = pts[-1]
    nfn = canopy_normal(top - UP * 0.5, squash=1.5)
    nb = 5
    for k in range(nb):
        az = 2 * math.pi * k / nb + R.uniform(-0.3, 0.3)
        d = Vector((math.cos(az), math.sin(az), R.uniform(0.5, 0.9))).normalized()
        s = pts[int(R.uniform(0.65, 0.9) * (n - 1))]
        L = R.uniform(2.5, 3.8)
        tube(geo, [s, s + d * L * 0.5, s + d * L], [radii[5] * 0.6, radii[5] * 0.4, 0.04], segs=5, tex_m=1.0)
        leaf_clump(geo, R, s + d * L + UP * 0.3, 2.2, 11, (2.6, 3.4), nfn, Vector((d.x, d.y, 0.2)))
    leaf_clump(geo, R, top + UP * 0.6, 2.4, 14, (2.8, 3.5), nfn, UP)
    return geo.build(name, [M["bark"], M["leaf"]], col)


def palm(name, seed, M, col):
    R = random.Random(seed)
    geo = Geo()
    H = R.uniform(9, 13)
    n = 22
    az = R.uniform(0, 2 * math.pi)
    bend = R.uniform(1.5, 3.5)
    pts = []
    for i in range(n):
        t = i / (n - 1)
        off = bend * t ** 2
        pts.append(Vector((math.cos(az) * off, math.sin(az) * off, -0.6 + t * (H + 0.6))))
    radii = [0.24 * (1 - 0.3 * i / (n - 1)) for i in range(n)]

    def rings(i, th, p):
        return 1 + 0.06 * abs(math.sin(p.z * math.pi / 0.32)) + 0.6 * math.exp(-max(p.z + 0.2, 0) / 0.4)

    # densify for ring scars
    dense = []
    for i in range(n - 1):
        for k in range(4):
            dense.append(pts[i].lerp(pts[i + 1], k / 4))
    dense.append(pts[-1])
    dr = [0.24 * (1 - 0.3 * i / (len(dense) - 1)) for i in range(len(dense))]
    tube(geo, dense, dr, segs=12, tex_m=1.0, radial_fn=rings)
    top = pts[-1]
    nf = R.randint(12, 15)
    nfn = lambda x: ((Vector(x) - top) * 0.6 + UP).normalized()
    for k in range(nf):
        a = 2 * math.pi * k / nf + R.uniform(-0.2, 0.2)
        el = R.uniform(-0.25, 0.85)
        d = Vector((math.cos(a) * math.cos(el), math.sin(a) * math.cos(el), math.sin(el)))
        L = R.uniform(3.8, 5.0)
        side = d.cross(UP).normalized()
        fp, fs, fw = [], [], []
        rows = 10
        for i in range(rows):
            t = i / (rows - 1)
            fp.append(top + d * L * t + Vector((0, 0, -1)) * L * 0.55 * t * t)
            fs.append(side)
            fw.append(L * 0.62)
        strip(geo, fp, fs, fw, Q_PALM, fold=0.18, mat_index=1, normal_fn=nfn, up=UP)
    # fruit cluster hidden under the crown
    tube(geo, [top - UP * 0.2, top + UP * 0.4], [0.28, 0.12], segs=10, tex_m=1.0)
    return geo.build(name, [M["bark"], M["leaf"]], col)


def fern(name, seed, M, col):
    R = random.Random(seed)
    geo = Geo()
    nf = R.randint(9, 13)
    nfn = lambda x: (Vector((x[0] * 0.5, x[1] * 0.5, 0.0)) + UP).normalized()
    for k in range(nf):
        a = 2 * math.pi * k / nf + R.uniform(-0.25, 0.25)
        el = R.uniform(0.7, 1.25)
        d = Vector((math.cos(a) * math.cos(el), math.sin(a) * math.cos(el), math.sin(el)))
        L = R.uniform(1.4, 2.1)
        side = d.cross(UP).normalized()
        fp, fs, fw = [], [], []
        for i in range(7):
            t = i / 6
            fp.append(Vector((0, 0, 0.05)) + d * L * t + Vector((0, 0, -1)) * L * 0.5 * t * t)
            fs.append(side)
            fw.append(L * 0.8)
        strip(geo, fp, fs, fw, Q_FERN, fold=0.08, mat_index=0, normal_fn=nfn, up=UP)
    return geo.build(name, [M["leaf"]], col)


def bush(name, seed, M, col):
    R = random.Random(seed)
    geo = Geo()
    c = Vector((0, 0, 0.7))
    nfn = canopy_normal(c, squash=1.0, up=0.3)
    for _ in range(44):
        d = rand_dir(R, UP * 0.7 + Vector((R.uniform(-1, 1), R.uniform(-1, 1), 0)), 0.5)
        base = Vector((R.uniform(-0.4, 0.4), R.uniform(-0.4, 0.4), R.uniform(0.0, 0.5)))
        L = R.uniform(1.2, 1.7)
        card(geo, base, d, perp(R, d), L, L * 0.95, Q_CLUSTER, droop=0.25, rows=3, fold=0.05,
             mat_index=0, normal_fn=nfn)
    return geo.build(name, [M["leaf"]], col)


def taro(name, seed, M, col):
    R = random.Random(seed)
    geo = Geo()
    nl = R.randint(5, 8)
    nfn = lambda x: (Vector((x[0] * 0.3, x[1] * 0.3, 0.0)) + UP).normalized()
    for k in range(nl):
        a = 2 * math.pi * k / nl + R.uniform(-0.3, 0.3)
        h = R.uniform(0.8, 1.5)
        out = Vector((math.cos(a), math.sin(a), 0))
        tip = out * R.uniform(0.3, 0.6) + UP * h
        pts = [Vector((0, 0, -0.1)).lerp(tip, i / 5) + out * 0.15 * math.sin(i / 5 * math.pi) for i in range(6)]
        tube(geo, pts, [0.035 - 0.015 * i / 5 for i in range(6)], segs=5, tex_m=0.5, mat_index=0)
        L = R.uniform(0.9, 1.3)
        d = (out + UP * R.uniform(-0.9, -0.3)).normalized()
        side = d.cross(UP).normalized()
        card(geo, tip - d * L * 0.1, d, side, L, L, Q_HEART, droop=0.15, rows=4, fold=0.1,
             mat_index=1, normal_fn=nfn)
    return geo.build(name, [M["stem"], M["leaf"]], col)


def log(name, seed, M, col):
    R = random.Random(seed)
    geo = Geo()
    L = 9.0
    pts = [Vector((-L / 2 + L * i / 15, math.sin(i * 0.4) * 0.2, 0.35 + math.sin(i * 0.7) * 0.05)) for i in range(16)]
    radii = [0.5 - 0.12 * i / 15 for i in range(16)]
    tube(geo, pts, radii, segs=16, tex_m=1.5, radial_fn=lambda i, th, p: 1 + 0.06 * math.sin(th * 5 + i))
    # broken branch stubs
    for t in (0.3, 0.65):
        b = pts[int(t * 15)]
        d = Vector((R.uniform(-0.3, 0.3), R.choice((-1, 1)), R.uniform(0.3, 0.9))).normalized()
        tube(geo, [b, b + d * 1.0, b + d * 1.8], [0.14, 0.1, 0.05], segs=7, tex_m=0.8)
    # end caps
    for end, r in ((pts[0], radii[0]), (pts[-1], radii[-1])):
        cverts = [end] + [end + Vector((0, math.cos(a), math.sin(a))) * r * 1.02 for a in
                          [2 * math.pi * k / 16 for k in range(16)]]
        cuvs = [(0.5, 0.5)] + [(0.5 + 0.5 * math.cos(2 * math.pi * k / 16), 0.5 + 0.5 * math.sin(2 * math.pi * k / 16)) for k in range(16)]
        cf = [(0, 1 + k, 1 + (k + 1) % 16) for k in range(16)]
        geo.add(cverts, cf, cuvs, 0)
    return geo.build(name, [M["bark"]], col)


def rock(name, seed, M, col, size=(2.4, 2.0, 1.4)):
    R = random.Random(seed)
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=4, radius=1.0)
    off = Vector((R.uniform(0, 100), R.uniform(0, 100), R.uniform(0, 100)))
    for v in bm.verts:
        p = v.co.copy()
        n1 = noise.fractal(p * 0.9 + off, 0.9, 2.0, 5)
        n2 = noise.ridged_multi_fractal(p * 1.6 + off, 1.0, 2.0, 4, 1.0, 2.0)
        r = 1 + 0.3 * n1 - 0.06 * n2
        p = p * r
        p = Vector((p.x * size[0] / 2, p.y * size[1] / 2, p.z * size[2] / 2))
        if p.z < -0.15 * size[2]:
            p.z = -0.15 * size[2] + (p.z + 0.15 * size[2]) * 0.25
        v.co = p
    uv = bm.loops.layers.uv.new("UVMap")
    bm.normal_update()
    for f in bm.faces:
        n = f.normal
        ax = max(range(3), key=lambda i: abs(n[i]))
        for l in f.loops:
            c = l.vert.co
            u, w = [(c.y, c.z), (c.x, c.z), (c.x, c.y)][ax]
            l[uv].uv = (u / 2.5, w / 2.5)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    for p in me.polygons:
        p.use_smooth = True
    me.materials.append(M["rock"])
    ob = bpy.data.objects.new(name, me)
    col.objects.link(ob)
    return ob


def build(export=True):
    col = clear_collection("Flora")
    M = mats()
    objs = [
        giant_tree("tree_giant_a", 3, M, col),
        giant_tree("tree_giant_b", 17, M, col),
        mid_tree("tree_mid_a", 5, M, col),
        mid_tree("tree_mid_b", 29, M, col),
        canopy_tree("tree_canopy_a", 31, M, col),
        canopy_tree("tree_canopy_b", 37, M, col),
        palm("palm_a", 7, M, col),
        palm("palm_b", 41, M, col),
        bush("bush_a", 9, M, col),
        fern("fern_a", 11, M, col),
        fern("fern_b", 23, M, col),
        taro("taro_a", 13, M, col),
        log("log_a", 15, M, col),
    ]
    rocks = [
        rock("rock_a", 101, M, col, (2.6, 2.2, 1.6)),
        rock("rock_b", 202, M, col, (1.6, 1.3, 1.1)),
        rock("rock_c", 303, M, col, (4.0, 3.0, 1.2)),
    ]
    # lay them out in a row for inspection
    for i, o in enumerate(objs + rocks):
        o.location = (i * 14 - 80, 0, 0)
    for o in objs + rocks:
        print(o.name, len(o.data.vertices), "verts", len(o.data.polygons), "faces")
    if export:
        for o in objs + rocks:
            o.location = (0, 0, 0)
        export_glb(objs, "flora.glb")
        export_glb(rocks, "rocks.glb")
        for i, o in enumerate(objs + rocks):
            o.location = (i * 14 - 80, 0, 0)
    return objs + rocks
