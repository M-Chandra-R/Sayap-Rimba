# Level-of-detail meshes for flora + rocks, exported to public/assets/lods.glb.
# Each LOD is an Empty "<name>_lod<k>" with one child per material ("<name>_lod<k>_<material>").
# Bark/rock: Decimate (collapse), small bark pieces dropped at the far level.
# Leaf cards: a random subset of card islands kept and scaled up to keep the crown's coverage.
# Materials are not exported; three.js reuses the LOD0 materials by name.
import os, sys, random
import bpy, bmesh
from mathutils import Vector

HERE = os.path.dirname(os.path.abspath(__file__)) if "__file__" in globals() else \
    r"C:\Users\Chandra.Ramadhan\Documents\playground\3d-game\blender"
sys.path.insert(0, HERE)
from common import OUT, clear_collection

LEAF = ("leaves",)
# name: [(bark ratio, leaf keep fraction, scale leaf islands, drop small bark), ...] per LOD level
PLAN = {
    "tree_giant_a": [(0.28, 0.5, True, False), (0.1, 0.22, True, True)],
    "tree_giant_b": [(0.28, 0.5, True, False), (0.1, 0.22, True, True)],
    "tree_mid_a": [(0.32, 0.5, True, False), (0.12, 0.25, True, True)],
    "tree_mid_b": [(0.32, 0.5, True, False), (0.12, 0.25, True, True)],
    "tree_canopy_a": [(0.5, 0.6, True, False), (0.25, 0.35, True, True)],
    "tree_canopy_b": [(0.5, 0.6, True, False), (0.25, 0.35, True, True)],
    "palm_a": [(0.3, 1.0, False, False), (0.1, 0.75, False, True)],
    "palm_b": [(0.3, 1.0, False, False), (0.1, 0.75, False, True)],
    "bush_a": [(1.0, 0.5, True, False)],
    "fern_a": [(1.0, 0.55, False, False)],
    "fern_b": [(1.0, 0.55, False, False)],
    "taro_a": [(0.5, 0.6, False, False)],
    "log_a": [(0.35, 1.0, False, False), (0.14, 1.0, False, False)],
    "rock_a": [(0.25, 1.0, False, False), (0.08, 1.0, False, False)],
    "rock_b": [(0.25, 1.0, False, False), (0.08, 1.0, False, False)],
    "rock_c": [(0.25, 1.0, False, False), (0.08, 1.0, False, False)],
}


def islands(faces):
    seen, out = set(), []
    fset = set(faces)
    for f in faces:
        if f in seen:
            continue
        group, stack = [], [f]
        seen.add(f)
        while stack:
            g = stack.pop()
            group.append(g)
            for e in g.edges:
                for h in e.link_faces:
                    if h in fset and h not in seen:
                        seen.add(h)
                        stack.append(h)
        out.append(group)
    return out


def part_mesh(src, mat_index, keep, scale, drop_small, seed):
    """Copy of src's mesh with only one material's faces, thinned to `keep` of its islands."""
    bm = bmesh.new()
    bm.from_mesh(src.data)
    bm.faces.ensure_lookup_table()
    bmesh.ops.delete(bm, geom=[f for f in bm.faces if f.material_index != mat_index], context="FACES")
    faces = list(bm.faces)
    if not faces:
        bm.free()
        return None
    isl = islands(faces)
    dead = []
    if keep < 1.0:
        R = random.Random(seed)
        R.shuffle(isl)
        n = max(1, round(len(isl) * keep))
        dead = isl[n:]
        if scale:
            k = min(1.55, (1.0 / keep) ** 0.5 * 0.92)
            for g in isl[:n]:
                vs = {v for f in g for v in f.verts}
                c = sum((v.co for v in vs), Vector()) / len(vs)
                for v in vs:
                    v.co = c + (v.co - c) * k
    elif drop_small and len(isl) > 1:
        # keep the largest pieces covering 85% of the bark area (trunk, main limbs)
        isl.sort(key=lambda g: -sum(f.calc_area() for f in g))
        total = sum(f.calc_area() for g in isl for f in g)
        acc = 0.0
        for i, g in enumerate(isl):
            if acc >= total * 0.85:
                dead = isl[i:]
                break
            acc += sum(f.calc_area() for f in g)
    if dead:
        bmesh.ops.delete(bm, geom=[f for g in dead for f in g], context="FACES")
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context="VERTS")
    me = src.data.copy()
    bm.to_mesh(me)
    bm.free()
    return me


def make_lod(src, level, cfg, col):
    ratio, keep, scale, drop_small = cfg
    root = bpy.data.objects.new(f"{src.name}_lod{level}", None)
    col.objects.link(root)
    parts = []
    for i, slot in enumerate(src.material_slots):
        mname = slot.material.name
        leaf = mname in LEAF
        me = part_mesh(src, i, keep if leaf else 1.0, scale and leaf, drop_small and not leaf, hash((src.name, level)) & 0xffff)
        if me is None:
            continue
        ob = bpy.data.objects.new(f"{src.name}_lod{level}_{mname}", me)
        col.objects.link(ob)
        ob.parent = root
        if not leaf and ratio < 1.0:
            m = ob.modifiers.new("decimate", "DECIMATE")
            m.decimate_type = "COLLAPSE"
            m.ratio = ratio
            m.use_collapse_triangulate = True
        parts.append(ob)
    return root, parts


def tri_count(ob):
    dg = bpy.context.evaluated_depsgraph_get()
    me = ob.evaluated_get(dg).to_mesh()
    n = sum(len(p.vertices) - 2 for p in me.polygons)
    ob.evaluated_get(dg).to_mesh_clear()
    return n


def build(export=True):
    col = clear_collection("LOD")
    roots, everything = [], []
    for name, levels in PLAN.items():
        src = bpy.data.objects[name]
        base = sum(len(p.vertices) - 2 for p in src.data.polygons)
        msg = [f"{name} {base}"]
        for li, cfg in enumerate(levels, start=1):
            root, parts = make_lod(src, li, cfg, col)
            roots.append(root)
            everything += [root] + parts
            msg.append(f"lod{li} {sum(tri_count(p) for p in parts)}")
        print("  ".join(msg))
    # lay out next to the originals for inspection, export at the origin
    for r in roots:
        r.location = (0, 0, 0)
    if export:
        bpy.ops.object.select_all(action="DESELECT")
        for o in everything:
            o.select_set(True)
        bpy.context.view_layer.objects.active = roots[0]
        path = os.path.join(OUT, "lods.glb")
        bpy.ops.export_scene.gltf(
            filepath=path, export_format="GLB", use_selection=True, export_apply=True,
            export_yup=True, export_materials="NONE", export_texcoords=True, export_normals=True,
            export_vertex_color="NONE", export_animations=False, export_tangents=False,
        )
        print("exported", path, round(os.path.getsize(path) / 1e6, 2), "MB")
    for i, r in enumerate(roots):
        r.location = (i * 8 - 80, 40, 0)
    return roots
