# Shared helpers for building game assets in Blender: PBR materials, geometry builders, export.
import bpy, bmesh, math, os, random
from mathutils import Vector, Matrix, noise

ROOT = r"C:\Users\Chandra.Ramadhan\Documents\playground\3d-game"
TEX = os.path.join(ROOT, "blender", "textures")
OUT = os.path.join(ROOT, "public", "assets")
os.makedirs(OUT, exist_ok=True)


# ---------------------------------------------------------------- scene utils
def clear_collection(name):
    col = bpy.data.collections.get(name)
    if col:
        for o in list(col.objects):
            bpy.data.objects.remove(o, do_unlink=True)
    else:
        col = bpy.data.collections.new(name)
        bpy.context.scene.collection.children.link(col)
    return col


def purge_orphans():
    for blk in (bpy.data.meshes, bpy.data.materials, bpy.data.images):
        for d in list(blk):
            if d.users == 0:
                blk.remove(d)


def load_img(fname, noncolor=False):
    path = os.path.join(TEX, fname)
    img = bpy.data.images.load(path, check_existing=True)
    img.reload()
    if noncolor:
        img.colorspace_settings.is_data = True
    return img


def bsdf_of(mat):
    return next(n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED")


def make_material(name, col=None, nrm=None, rgh=None, alpha=False, color=(1, 1, 1, 1),
                  roughness=0.8, metallic=0.0, nrm_strength=1.0, emission=None, emission_strength=1.0,
                  double_sided=False):
    mat = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree
    for n in list(nt.nodes):
        if n.type not in ("BSDF_PRINCIPLED", "OUTPUT_MATERIAL"):
            nt.nodes.remove(n)
    bsdf = bsdf_of(mat)
    bsdf.inputs["Base Color"].default_value = color
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = metallic
    x = -500
    if col:
        it = nt.nodes.new("ShaderNodeTexImage")
        it.image = load_img(col)
        it.location = (x, 300)
        nt.links.new(it.outputs["Color"], bsdf.inputs["Base Color"])
        if alpha:
            nt.links.new(it.outputs["Alpha"], bsdf.inputs["Alpha"])
    if rgh:
        it = nt.nodes.new("ShaderNodeTexImage")
        it.image = load_img(rgh, True)
        it.location = (x, 0)
        nt.links.new(it.outputs["Color"], bsdf.inputs["Roughness"])
    if nrm:
        it = nt.nodes.new("ShaderNodeTexImage")
        it.image = load_img(nrm, True)
        it.location = (x - 300, -300)
        nm = nt.nodes.new("ShaderNodeNormalMap")
        nm.location = (x, -300)
        nm.inputs["Strength"].default_value = nrm_strength
        nt.links.new(it.outputs["Color"], nm.inputs["Color"])
        nt.links.new(nm.outputs["Normal"], bsdf.inputs["Normal"])
    if emission:
        bsdf.inputs["Emission Color"].default_value = emission
        bsdf.inputs["Emission Strength"].default_value = emission_strength
    mat.use_backface_culling = not double_sided
    try:
        if alpha:
            mat.surface_render_method = "DITHERED"
    except Exception:
        pass
    return mat


# ---------------------------------------------------------------- geometry builder
class Geo:
    """Accumulates verts/faces/uvs (+ optional custom normals) per material slot."""

    def __init__(self):
        self.v, self.f, self.uv, self.n, self.mi = [], [], [], [], []

    def add(self, verts, faces, uvs, mat_index=0, normals=None):
        o = len(self.v)
        self.v += [Vector(p) for p in verts]
        self.uv += list(uvs)
        self.n += list(normals) if normals else [None] * len(verts)
        for f in faces:
            self.f.append(tuple(i + o for i in f))
            self.mi.append(mat_index)

    def build(self, name, materials, collection, smooth=True):
        me = bpy.data.meshes.new(name)
        me.from_pydata([tuple(p) for p in self.v], [], self.f)
        me.update()
        uvl = me.uv_layers.new(name="UVMap")
        for poly in me.polygons:
            poly.material_index = self.mi[poly.index]
            poly.use_smooth = smooth
            for li in poly.loop_indices:
                vi = me.loops[li].vertex_index
                uvl.data[li].uv = self.uv[vi]
        for m in materials:
            me.materials.append(m)
        me.update()
        if any(n is not None for n in self.n):
            base = [Vector(vn.vector) for vn in me.vertex_normals]
            custom = [tuple((self.n[i] if self.n[i] is not None else base[i]).normalized()) for i in range(len(self.v))]
            me.normals_split_custom_set_from_vertices(custom)
        ob = bpy.data.objects.new(name, me)
        collection.objects.link(ob)
        return ob


def frames_along(pts):
    n = len(pts)
    T = []
    for i in range(n):
        a, b = pts[max(i - 1, 0)], pts[min(i + 1, n - 1)]
        T.append((b - a).normalized())
    N = [T[0].orthogonal().normalized()]
    for i in range(1, n):
        prev = N[-1]
        v = prev - T[i] * prev.dot(T[i])
        N.append(v.normalized() if v.length > 1e-6 else prev)
    B = [T[i].cross(N[i]).normalized() for i in range(n)]
    return T, N, B


def tube(geo, pts, radii, segs=8, tex_m=2.0, radial_fn=None, mat_index=0, v_offset=0.0):
    pts = [Vector(p) for p in pts]
    T, N, B = frames_along(pts)
    avg_r = sum(radii) / len(radii)
    u_rep = max(1, round(2 * math.pi * avg_r / tex_m))
    verts, uvs, faces = [], [], []
    L = v_offset
    for i, p in enumerate(pts):
        if i > 0:
            L += (pts[i] - pts[i - 1]).length
        for j in range(segs + 1):
            th = 2 * math.pi * j / segs
            r = radii[i] * (radial_fn(i, th, p) if radial_fn else 1.0)
            verts.append(p + (N[i] * math.cos(th) + B[i] * math.sin(th)) * r)
            uvs.append((j / segs * u_rep, L / tex_m))
    row = segs + 1
    for i in range(len(pts) - 1):
        for j in range(segs):
            a = i * row + j
            faces.append((a, a + 1, a + row + 1, a + row))
    geo.add(verts, faces, uvs, mat_index)
    return L


def strip(geo, pts, side_vecs, widths, uvrect, fold=0.0, mat_index=0, normal_fn=None, up=None):
    """Leaf card / frond: rows of (left, centre, right) verts along a centreline."""
    u0, v0, u1, v1 = uvrect
    n = len(pts)
    verts, uvs, faces, nrms = [], [], [], []
    for i in range(n):
        t = i / (n - 1)
        p, s, w = Vector(pts[i]), Vector(side_vecs[i]).normalized(), widths[i]
        a = (Vector(pts[min(i + 1, n - 1)]) - Vector(pts[max(i - 1, 0)])).normalized()
        nn = s.cross(a).normalized()
        if up is not None and nn.dot(up) < 0:
            nn = -nn
        v = v0 + (v1 - v0) * t
        verts += [p - s * w * 0.5, p + nn * fold * w, p + s * w * 0.5]
        uvs += [(u0, v), ((u0 + u1) * 0.5, v), (u1, v)]
        if normal_fn:
            nrms += [normal_fn(x) for x in verts[-3:]]
    for i in range(n - 1):
        a = i * 3
        faces.append((a, a + 1, a + 4, a + 3))
        faces.append((a + 1, a + 2, a + 5, a + 4))
    geo.add(verts, faces, uvs, mat_index, nrms if normal_fn else None)


def card(geo, base, direction, side, length, width, uvrect, droop=0.0, rows=3, fold=0.0,
         mat_index=0, normal_fn=None, up=Vector((0, 0, 1))):
    d = Vector(direction).normalized()
    s = Vector(side).normalized()
    pts, sides, ws = [], [], []
    for i in range(rows):
        t = i / (rows - 1)
        pts.append(Vector(base) + d * length * t + Vector((0, 0, -1)) * droop * length * t * t)
        sides.append(s)
        ws.append(width)
    strip(geo, pts, sides, ws, uvrect, fold, mat_index, normal_fn, up)


# ---------------------------------------------------------------- export
def export_glb(objects, filename):
    bpy.ops.object.select_all(action="DESELECT")
    for o in objects:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objects[0]
    path = os.path.join(OUT, filename)
    bpy.ops.export_scene.gltf(
        filepath=path, export_format="GLB", use_selection=True, export_apply=True,
        export_yup=True, export_image_format="AUTO", export_materials="EXPORT",
        export_vertex_color="ACTIVE", export_animations=False, export_tangents=False,
        export_jpeg_quality=90,
    )
    print("exported", path, round(os.path.getsize(path) / 1e6, 2), "MB")
    return path
