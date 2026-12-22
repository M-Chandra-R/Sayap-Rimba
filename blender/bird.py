# Player bird (separately pivoted wing segments for procedural flapping), golden feather, nest.
import bpy, math, random, sys, importlib
from mathutils import Vector

sys.path.insert(0, r"C:\Users\Chandra.Ramadhan\Documents\playground\3d-game\blender")
import common
importlib.reload(common)
from common import Geo, tube, strip, make_material, clear_collection, export_glb

# Bird faces +Y in Blender (-Z in three.js), Z up.


def tinted(name, tex, nrm, rgb, rough=0.6, alpha=False):
    m = make_material(name, tex, nrm, roughness=rough, alpha=alpha, double_sided=alpha)
    nt = m.node_tree
    bsdf = next(n for n in nt.nodes if n.type == "BSDF_PRINCIPLED")
    img = next(n for n in nt.nodes if n.type == "TEX_IMAGE" and n.image.name.startswith(tex.split(".")[0]))
    mix = nt.nodes.new("ShaderNodeMix")
    mix.data_type = "RGBA"
    mix.blend_type = "MULTIPLY"
    mix.inputs["Factor"].default_value = 1.0
    mix.inputs["B"].default_value = (*rgb, 1)
    nt.links.new(img.outputs["Color"], mix.inputs["A"])
    nt.links.new(mix.outputs["Result"], bsdf.inputs["Base Color"])
    return m


def body(col, M):
    geo = Geo()
    prof = [(-0.312, 0.003, 0.00), (-0.30, 0.040, 0.00), (-0.24, 0.075, 0.00), (-0.16, 0.110, 0.00), (-0.06, 0.128, 0.01),
            (0.04, 0.120, 0.02), (0.11, 0.090, 0.04), (0.16, 0.066, 0.07), (0.20, 0.074, 0.09),
            (0.25, 0.072, 0.10), (0.29, 0.055, 0.10), (0.315, 0.030, 0.095), (0.322, 0.003, 0.094)]
    pts = [Vector((0, y, z)) for y, r, z in prof]
    radii = [r for y, r, z in prof]
    # slightly taller than wide, flatter belly
    tube(geo, pts, radii, segs=18, tex_m=0.12,
         radial_fn=lambda i, th, p: 1.0 + 0.12 * math.cos(th) ** 2 - 0.05 * max(0, -math.sin(th)))
    # head patch & tail coverts share the body material
    ob = geo.build("bird_body", [M["body"]], col)
    return ob


def beak(col, M):
    geo = Geo()
    pts = []
    for i in range(8):
        t = i / 7
        pts.append(Vector((0, 0.30 + 0.085 * math.sin(t * 1.4), 0.10 - 0.075 * t * t)))
    tube(geo, pts, [0.036 * (1 - t / 8) ** 1.6 + 0.002 for t in range(8)], segs=10, tex_m=0.05)
    low = [Vector((0, 0.30 + 0.05 * i / 4, 0.065 - 0.012 * i / 4)) for i in range(5)]
    tube(geo, low, [0.026 * (1 - i / 5) + 0.003 for i in range(5)], segs=8, tex_m=0.05)
    return geo.build("bird_beak", [M["beak"]], col)


def eyes(col, M):
    import bmesh
    obs = []
    for s in (1, -1):
        bm = bmesh.new()
        bmesh.ops.create_uvsphere(bm, u_segments=12, v_segments=8, radius=0.017)
        for v in bm.verts:
            v.co += Vector((s * 0.058, 0.262, 0.118))
        bm.loops.layers.uv.new("UVMap")
        me = bpy.data.meshes.new("eye")
        bm.to_mesh(me)
        bm.free()
        for p in me.polygons:
            p.use_smooth = True
        me.materials.append(M["eye"])
        # white facial patch behind the eye
        bm = bmesh.new()
        bmesh.ops.create_uvsphere(bm, u_segments=12, v_segments=8, radius=1)
        for v in bm.verts:
            v.co = Vector((v.co.x * 0.012, v.co.y * 0.04, v.co.z * 0.032)) + Vector((s * 0.052, 0.275, 0.1))
        bm.loops.layers.uv.new("UVMap")
        me2 = bpy.data.meshes.new("patch")
        bm.to_mesh(me2)
        bm.free()
        for p in me2.polygons:
            p.use_smooth = True
        me2.materials.append(M["patch"])
        for nm, m in (("bird_eye_" + ("L" if s > 0 else "R"), me), ("bird_face_" + ("L" if s > 0 else "R"), me2)):
            o = bpy.data.objects.new(nm, m)
            col.objects.link(o)
            obs.append(o)
    return obs


def wing_surface(geo, span0, span1, x0, x1, chord_fn, sweep_fn, nspan=8, nchord=5, mat_index=0, side=1):
    verts, uvs, faces = [], [], []
    for i in range(nspan + 1):
        s = i / nspan
        x = x0 + (x1 - x0) * s
        c = chord_fn(s)
        lead = sweep_fn(s)
        for k in range(nchord + 1):
            t = k / nchord
            y = lead - c * t
            z = 0.018 * math.sin(math.pi * t) * (1 - s * 0.5)
            verts.append(Vector((x * side, y, z)))
            uvs.append((span0 + (span1 - span0) * s, t * 0.95))
    row = nchord + 1
    for i in range(nspan):
        for k in range(nchord):
            a = i * row + k
            f = (a, a + row, a + row + 1, a + 1)
            faces.append(f if side > 0 else tuple(reversed(f)))
    geo.add(verts, faces, uvs, mat_index)


def wings(col, M):
    obs = []
    for side, tag in ((1, "L"), (-1, "R")):
        shoulder = Vector((side * 0.075, 0.07, 0.06))
        g1 = Geo()
        # inner wing, built relative to the shoulder pivot
        wing_surface(g1, 0.0, 0.42, 0.0, 0.26, lambda s: 0.24 - 0.02 * s, lambda s: 0.05 + 0.01 * s, side=side)
        inner = g1.build("wing_%s_inner" % tag, [M["wing"]], col)
        inner.location = shoulder
        g2 = Geo()
        wing_surface(g2, 0.42, 1.0, 0.0, 0.36,
                     lambda s: 0.22 * (1 - s) ** 0.6 + 0.05, lambda s: 0.06 - 0.10 * s * s, side=side)
        outer = g2.build("wing_%s_outer" % tag, [M["wing"]], col)
        outer.parent = inner
        outer.location = Vector((side * 0.26, 0, 0))
        obs += [inner, outer]
    return obs


def tail(col, M):
    geo = Geo()
    n = 5
    for k in range(n):
        a = (k - (n - 1) / 2) * 0.09
        d = Vector((math.sin(a), -math.cos(a), -0.06)).normalized()
        L = 0.48 - abs(k - 2) * 0.06
        base = Vector((0, -0.24, 0.01 + 0.002 * k))
        pts = [base + d * L * (i / 5) for i in range(6)]
        side = d.cross(Vector((0, 0, 1))).normalized()
        strip(geo, pts, [side] * 6, [0.06 * (1 - 0.3 * i / 5) for i in range(6)],
              (0.62 + 0.06 * k, 0.5, 0.66 + 0.06 * k, 0.93), fold=0.04, up=Vector((0, 0, 1)))
    return geo.build("bird_tail", [M["wing"]], col)


def feather_item(col, M):
    geo = Geo()
    L = 0.9
    pts = [Vector((0, 0, -L / 2 + L * i / 12)) + Vector((0.05 * math.sin(i / 12 * math.pi), 0, 0)) for i in range(13)]
    tube(geo, pts, [0.022 * (1 - i / 13) + 0.004 for i in range(13)], segs=8, tex_m=0.3)
    vane = pts[3:]
    w = [0.26 * math.sin(math.pi * min(1, (i + 0.5) / len(vane))) ** 0.7 for i in range(len(vane))]
    strip(geo, vane, [Vector((1, 0, 0))] * len(vane), w, (0, 0, 1, 1), fold=0.05, up=Vector((0, 1, 0)))
    return geo.build("golden_feather", [M["gold"]], col)


def nest(col, M):
    R = random.Random(5)
    geo = Geo()
    for k in range(70):
        r = R.uniform(1.0, 1.6)
        z = R.uniform(0.0, 0.7)
        a0 = R.uniform(0, 2 * math.pi)
        arc = R.uniform(1.2, 2.6)
        pts = []
        for i in range(7):
            a = a0 + arc * i / 6
            rr = r + 0.15 * math.sin(i + k)
            pts.append(Vector((math.cos(a) * rr, math.sin(a) * rr, z + 0.1 * math.sin(i * 1.3 + k) - (1.6 - r) * 0.3)))
        tube(geo, pts, [R.uniform(0.04, 0.07)] * 7, segs=5, tex_m=0.7)
    # bowl floor
    for k in range(30):
        a0 = R.uniform(0, 2 * math.pi)
        pts = [Vector((math.cos(a0) * 1.1 * (1 - i / 6) - math.cos(a0) * 0.5 * i / 6, math.sin(a0) * 1.1 * (1 - i / 6) + 0.3 * i / 6, 0.05)) for i in range(7)]
        tube(geo, pts, [0.05] * 7, segs=5, tex_m=0.7)
    return geo.build("nest", [M["bark"]], col)


def build(export=True):
    col = clear_collection("Bird")
    M = {
        "body": tinted("bird_body", "feather_body_col.jpg", "feather_body_nrm.jpg", (0.78, 0.07, 0.04), rough=0.55),
        "wing": make_material("bird_wing", "feather_wing_col.png", "feather_wing_nrm.jpg", alpha=True,
                              roughness=0.5, double_sided=True),
        "beak": make_material("bird_beak", color=(0.86, 0.82, 0.70, 1), roughness=0.35),
        "eye": make_material("bird_eye", color=(0.01, 0.01, 0.01, 1), roughness=0.05),
        "patch": make_material("bird_face", color=(0.92, 0.9, 0.86, 1), roughness=0.7),
        "gold": make_material("gold", "gold_col.jpg", "gold_nrm.jpg", roughness=0.22, metallic=1.0,
                              emission=(1.0, 0.65, 0.15, 1), emission_strength=0.6, double_sided=True),
        "bark": make_material("bark", "bark_col.jpg", "bark_nrm.jpg", "bark_rgh.jpg", nrm_strength=1.4),
    }
    root = bpy.data.objects.new("bird", None)
    col.objects.link(root)
    parts = [body(col, M), beak(col, M), tail(col, M)] + eyes(col, M) + wings(col, M)
    for p in parts:
        if p.parent is None:
            p.parent = root
    feather = feather_item(col, M)
    nst = nest(col, M)
    feather.location = (2, 0, 0.5)
    nst.location = (-4, 0, 0)
    if export:
        export_glb([root] + parts, "bird.glb")
        feather.location = (0, 0, 0)
        nst.location = (0, 0, 0)
        export_glb([feather, nst], "items.glb")
        feather.location = (2, 0, 0.5)
        nst.location = (-4, 0, 0)
    return root
