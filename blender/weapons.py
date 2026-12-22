# Comically oversized bird weapons, a jetpack and battle-royale loot, exported to public/assets/weapons.glb.
# Blender axes match the bird: +Y forward, Z up (three.js: -Z forward, Y up).
# Every gun's origin is the grip; an Empty "<gun>_muzzle" marks the barrel tip.
import os, sys, math
import bpy, bmesh
from mathutils import Vector, Matrix

HERE = os.path.dirname(os.path.abspath(__file__)) if "__file__" in globals() else \
    r"C:\Users\Chandra.Ramadhan\Documents\playground\3d-game\blender"
sys.path.insert(0, HERE)
from common import OUT, Geo, tube, make_material, clear_collection


def mats():
    m = lambda *a, **k: make_material(*a, **k)
    return {
        "metal": m("w_metal", color=(0.18, 0.19, 0.21, 1), roughness=0.32, metallic=1.0),
        "steel": m("w_steel", color=(0.62, 0.64, 0.66, 1), roughness=0.25, metallic=1.0),
        "orange": m("w_orange", color=(0.95, 0.32, 0.04, 1), roughness=0.38),
        "teal": m("w_teal", color=(0.02, 0.62, 0.58, 1), roughness=0.35),
        "purple": m("w_purple", color=(0.36, 0.08, 0.62, 1), roughness=0.4),
        "yellow": m("w_yellow", color=(0.98, 0.72, 0.02, 1), roughness=0.4),
        "olive": m("w_olive", color=(0.24, 0.3, 0.1, 1), roughness=0.7),
        "wood": m("w_wood", "bark_col.jpg", "bark_nrm.jpg", color=(1, 1, 1, 1), roughness=0.75),
        "red": m("w_red", color=(0.8, 0.04, 0.03, 1), roughness=0.35),
        "brass": m("w_brass", color=(0.85, 0.58, 0.18, 1), roughness=0.28, metallic=1.0),
        "black": m("w_black", color=(0.02, 0.02, 0.02, 1), roughness=0.5),
        "cream": m("w_cream", color=(0.95, 0.9, 0.78, 1), roughness=0.45),
        "pink": m("w_pink", color=(0.95, 0.42, 0.55, 1), roughness=0.5),
        "blue": m("w_blue", color=(0.08, 0.3, 0.85, 1), roughness=0.3, metallic=0.6),
        "glow_cyan": m("w_glow_cyan", color=(0.2, 0.9, 1.0, 1), roughness=0.05, emission=(0.2, 0.9, 1.0, 1), emission_strength=1.5),
        "glow_fire": m("w_glow_fire", color=(1.0, 0.5, 0.1, 1), roughness=0.5, emission=(1.0, 0.45, 0.05, 1), emission_strength=3.0),
        "green": m("w_green", color=(0.2, 0.6, 0.15, 1), roughness=0.5),
    }


def align_z(d):
    return Vector((0, 0, 1)).rotation_difference(Vector(d).normalized()).to_matrix().to_4x4()


class Part:
    """One bmesh with a material slot per added primitive."""

    def __init__(self, M):
        self.M = M
        self.bm = bmesh.new()
        self.bm.loops.layers.uv.verify()
        self.slots = []

    def _tag(self, before, mat):
        if mat not in self.slots:
            self.slots.append(mat)
        idx = self.slots.index(mat)
        for f in set(self.bm.faces) - before:
            f.material_index = idx
            f.smooth = True

    def cyl(self, p0, p1, r0, r1=None, mat="metal", segs=18):
        before = set(self.bm.faces)
        p0, p1 = Vector(p0), Vector(p1)
        d = p1 - p0
        M = Matrix.Translation((p0 + p1) / 2) @ align_z(d)
        bmesh.ops.create_cone(self.bm, cap_ends=True, cap_tris=False, segments=segs, radius1=r0,
                              radius2=r0 if r1 is None else r1, depth=d.length, matrix=M, calc_uvs=True)
        self._tag(before, mat)

    def box(self, c, size, mat="metal", rot=(0, 0, 0)):
        before = set(self.bm.faces)
        from mathutils import Euler
        M = Matrix.Translation(c) @ Euler(rot).to_matrix().to_4x4() @ Matrix.Diagonal((*size, 1))
        bmesh.ops.create_cube(self.bm, size=1.0, matrix=M, calc_uvs=True)
        self._tag(before, mat)

    def ball(self, c, r, scale=(1, 1, 1), mat="metal", segs=20, rings=12):
        before = set(self.bm.faces)
        M = Matrix.Translation(c) @ Matrix.Diagonal((r * scale[0], r * scale[1], r * scale[2], 1))
        bmesh.ops.create_uvsphere(self.bm, u_segments=segs, v_segments=rings, radius=1.0, matrix=M, calc_uvs=True)
        self._tag(before, mat)

    def build(self, name, col):
        me = bpy.data.meshes.new(name)
        self.bm.to_mesh(me)
        self.bm.free()
        for s in self.slots:
            me.materials.append(self.M[s])
        try:
            me.set_sharp_from_angle(angle=math.radians(35))
        except Exception:
            pass
        ob = bpy.data.objects.new(name, me)
        col.objects.link(ob)
        return ob


def marker(name, parent, loc, col):
    e = bpy.data.objects.new(name, None)
    e.empty_display_size = 0.05
    col.objects.link(e)
    e.parent = parent
    e.location = loc
    return e


# ---------------------------------------------------------------- guns
def blaster(M, col):
    p = Part(M)
    p.box((0, 0.15, 0.05), (0.14, 0.5, 0.16), "orange")
    p.box((0, 0.15, 0.145), (0.05, 0.42, 0.03), "metal")
    p.cyl((0, 0.38, 0.06), (0, 0.86, 0.06), 0.045, mat="metal")
    p.cyl((0, 0.8, 0.06), (0, 0.9, 0.06), 0.068, mat="teal")
    p.cyl((-0.085, 0.12, -0.07), (0.085, 0.12, -0.07), 0.12, mat="teal", segs=24)
    p.cyl((-0.09, 0.12, -0.07), (0.09, 0.12, -0.07), 0.05, mat="metal")
    p.box((0, -0.03, -0.06), (0.06, 0.08, 0.18), "metal", rot=(0.25, 0, 0))
    p.box((0, -0.2, 0.04), (0.09, 0.24, 0.12), "orange")
    p.box((0, -0.33, 0.03), (0.1, 0.04, 0.16), "black")
    ob = p.build("gun_blaster", col)
    marker("gun_blaster_muzzle", ob, (0, 0.92, 0.06), col)
    return ob


def shotgun(M, col):
    p = Part(M)
    for x in (-0.048, 0.048):
        p.cyl((x, 0.0, 0.07), (x, 1.02, 0.07), 0.05, mat="steel")
        p.cyl((x, 1.0, 0.07), (x, 1.04, 0.07), 0.058, mat="metal")
    for y in (0.35, 0.75):
        p.box((0, y, 0.07), (0.2, 0.04, 0.12), "metal")
    p.box((0, 0.02, 0.05), (0.17, 0.26, 0.17), "metal")
    p.box((0, 0.48, -0.0), (0.14, 0.28, 0.1), "wood")
    p.box((0, -0.32, -0.01), (0.11, 0.42, 0.17), "wood", rot=(-0.12, 0, 0))
    p.box((0, -0.07, -0.08), (0.05, 0.08, 0.14), "black", rot=(0.3, 0, 0))
    ob = p.build("gun_shotgun", col)
    marker("gun_shotgun_muzzle", ob, (0, 1.06, 0.07), col)
    return ob


def sniper(M, col):
    p = Part(M)
    p.cyl((0, 0.25, 0.06), (0, 1.5, 0.06), 0.035, mat="metal")
    p.box((0, 1.5, 0.06), (0.11, 0.1, 0.08), "metal")
    p.box((0, 0.05, 0.05), (0.12, 0.52, 0.15), "purple")
    p.cyl((0, -0.06, 0.2), (0, 0.36, 0.2), 0.045, mat="metal")
    p.cyl((0, 0.32, 0.2), (0, 0.42, 0.2), 0.045, 0.066, mat="metal")
    p.cyl((0, 0.415, 0.2), (0, 0.425, 0.2), 0.062, mat="glow_cyan")
    p.cyl((0, -0.1, 0.2), (0, -0.05, 0.2), 0.058, mat="metal")
    p.box((0, 0.15, 0.14), (0.04, 0.1, 0.06), "metal")
    p.box((0, -0.36, 0.03), (0.08, 0.36, 0.15), "purple")
    p.box((0, -0.55, 0.02), (0.1, 0.04, 0.18), "black")
    for x in (-1, 1):
        p.cyl((x * 0.03, 1.0, 0.03), (x * 0.11, 1.06, -0.22), 0.012, mat="metal", segs=8)
    ob = p.build("gun_sniper", col)
    marker("gun_sniper_muzzle", ob, (0, 1.57, 0.06), col)
    return ob


def minigun(M, col):
    p = Part(M)
    p.cyl((0, -0.18, 0.06), (0, 0.24, 0.06), 0.14, mat="yellow", segs=24)
    p.cyl((0, -0.22, 0.06), (0, -0.16, 0.06), 0.11, mat="metal")
    p.box((0, -0.04, -0.18), (0.26, 0.26, 0.2), "olive")
    p.box((0, -0.04, -0.07), (0.27, 0.27, 0.02), "yellow")
    p.box((0, 0.0, 0.24), (0.04, 0.2, 0.04), "black")
    p.box((0, -0.08, 0.19), (0.04, 0.04, 0.08), "black")
    p.box((0, 0.1, 0.19), (0.04, 0.04, 0.08), "black")
    ob = p.build("gun_minigun", col)
    # spinning barrel cluster as its own child, rotated around its local Y axis in the game
    b = Part(M)
    for k in range(6):
        a = k / 6 * math.tau
        x, z = math.cos(a) * 0.07, math.sin(a) * 0.07
        b.cyl((x, 0.0, z), (x, 0.92, z), 0.026, mat="metal", segs=10)
    for y, r in ((0.45, 0.115), (0.86, 0.12)):
        b.cyl((0, y - 0.025, 0), (0, y + 0.025, 0), r, mat="yellow", segs=20)
    b.cyl((0, -0.02, 0), (0, 0.92, 0), 0.03, mat="steel", segs=10)
    bar = b.build("gun_minigun_barrels", col)
    bar.parent = ob
    bar.location = (0, 0.24, 0.06)
    marker("gun_minigun_muzzle", ob, (0, 1.2, 0.06), col)
    return ob


def jetpack(M, col):
    p = Part(M)
    for x in (-0.075, 0.075):
        p.cyl((x, -0.22, 0.2), (x, 0.1, 0.2), 0.055, mat="red", segs=20)
        p.ball((x, 0.1, 0.2), 0.055, mat="red")
        p.cyl((x, -0.22, 0.2), (x, -0.27, 0.2), 0.04, mat="metal")
        p.cyl((x, -0.265, 0.2), (x, -0.33, 0.2), 0.035, 0.055, mat="steel")
        p.cyl((x, -0.328, 0.2), (x, -0.332, 0.2), 0.05, mat="glow_fire")
        p.box((x, 0.02, 0.2), (0.118, 0.02, 0.118), "metal")
    p.box((0, -0.06, 0.17), (0.11, 0.26, 0.05), "metal")
    p.box((0, -0.0, 0.11), (0.2, 0.05, 0.02), "black")
    p.box((0, -0.12, 0.11), (0.2, 0.05, 0.02), "black")
    p.cyl((0, -0.06, 0.2), (0, -0.06, 0.26), 0.02, mat="yellow", segs=10)
    ob = p.build("jetpack", col)
    marker("jet_flame_L", ob, (0.075, -0.335, 0.2), col)
    marker("jet_flame_R", ob, (-0.075, -0.335, 0.2), col)
    return ob


# ---------------------------------------------------------------- loot (about 1 m across)
def pk_ammo(M, col):
    p = Part(M)
    p.box((0, 0, 0.25), (0.9, 0.6, 0.5), "olive")
    p.box((0, 0, 0.51), (0.94, 0.64, 0.04), "metal")
    p.box((0, 0.305, 0.25), (0.5, 0.02, 0.12), "yellow")
    for i in range(3):
        x = -0.22 + i * 0.22
        p.cyl((x, -0.2, 0.6), (x, 0.12, 0.6), 0.06, mat="brass")
        p.cyl((x, 0.12, 0.6), (x, 0.28, 0.6), 0.06, 0.012, mat="steel")
    return p.build("pk_ammo", col)


def pk_armor(M, col):
    p = Part(M)
    p.ball((0, 0, 0.32), 0.42, scale=(1, 1.1, 0.8), mat="blue", segs=24, rings=14)
    p.cyl((0, 0, 0.1), (0, 0, 0.16), 0.5, mat="metal", segs=28)
    p.box((0, 0.36, 0.28), (0.5, 0.06, 0.12), "black")
    p.box((0, 0.0, 0.66), (0.08, 0.5, 0.06), "yellow")
    return p.build("pk_armor", col)


def pk_fuel(M, col):
    p = Part(M)
    p.box((0, 0, 0.38), (0.5, 0.26, 0.7), "red")
    p.box((0, 0, 0.78), (0.32, 0.08, 0.1), "black")
    p.cyl((0.16, 0, 0.73), (0.24, 0, 0.88), 0.05, mat="yellow", segs=12)
    p.box((0, 0.135, 0.38), (0.36, 0.01, 0.4), "yellow")
    return p.build("pk_fuel", col)


def pk_egg(M, col):
    p = Part(M)
    p.ball((0, 0, 0.42), 0.32, scale=(1, 1, 1.3), mat="cream", segs=24, rings=16)
    p.cyl((0, 0, 0.36), (0, 0, 0.46), 0.33, mat="red", segs=24)
    p.cyl((0, 0, 0.82), (0, 0.04, 0.98), 0.018, mat="black", segs=8)
    p.ball((0, 0.05, 1.0), 0.05, mat="glow_fire", segs=10, rings=6)
    return p.build("pk_egg", col)


def pk_shield(M, col):
    p = Part(M)
    p.ball((0, 0, 0.5), 0.42, mat="glow_cyan", segs=24, rings=16)
    p.cyl((0, 0, 0.47), (0, 0, 0.53), 0.5, mat="steel", segs=28)
    p.cyl((0, 0, 0.0), (0, 0, 0.12), 0.22, 0.12, mat="metal", segs=16)
    return p.build("pk_shield", col)


def pk_heal(M, col):
    geo = Geo()
    pts = [Vector((math.sin(t * 2.4) * 0.22, (t - 0.5) * 0.9, 0.18 + 0.12 * math.sin(t * math.pi) + 0.05 * math.cos(t * 7)))
           for t in [i / 16 for i in range(17)]]
    radii = [0.07 + 0.03 * math.sin(math.pi * i / 16) for i in range(17)]
    tube(geo, pts, radii, segs=14, tex_m=0.4)
    worm = geo.build("pk_heal", [M["pink"]], col)
    # googly eyes
    p = Part(M)
    tip = pts[-1]
    for s in (-1, 1):
        p.ball((tip.x + s * 0.045, tip.y + 0.04, tip.z + 0.06), 0.035, mat="cream", segs=12, rings=8)
        p.ball((tip.x + s * 0.045, tip.y + 0.07, tip.z + 0.07), 0.016, mat="black", segs=8, rings=6)
    p.cyl((0, 0, 0.0), (0, 0, 0.04), 0.3, mat="green", segs=20)
    eyes = p.build("pk_heal_eyes", col)
    eyes.parent = worm
    return worm


def build(export=True):
    col = clear_collection("Weapons")
    M = mats()
    guns = [blaster(M, col), shotgun(M, col), sniper(M, col), minigun(M, col)]
    jp = jetpack(M, col)
    loot = [pk_ammo(M, col), pk_armor(M, col), pk_fuel(M, col), pk_egg(M, col), pk_shield(M, col), pk_heal(M, col)]
    roots = guns + [jp] + loot
    everything = [o for o in col.objects]
    if export:
        for r in roots:
            r.location = (0, 0, 0)
        bpy.ops.object.select_all(action="DESELECT")
        for o in everything:
            o.select_set(True)
        bpy.context.view_layer.objects.active = roots[0]
        path = os.path.join(OUT, "weapons.glb")
        bpy.ops.export_scene.gltf(
            filepath=path, export_format="GLB", use_selection=True, export_apply=True, export_yup=True,
            export_materials="EXPORT", export_vertex_color="NONE", export_animations=False, export_tangents=False,
            export_jpeg_quality=85,
        )
        print("exported", path, round(os.path.getsize(path) / 1e6, 2), "MB")
    # spread out for inspection
    for i, r in enumerate(roots):
        r.location = (i * 1.6 - 8, -30, 0)
    return roots
