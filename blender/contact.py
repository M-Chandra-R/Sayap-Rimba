# Builds a thumbnail sheet of generated textures for quick visual checks.
import bpy, numpy as np, os

TEX = r"C:\Users\Chandra.Ramadhan\Documents\playground\3d-game\blender\textures"


def sheet(names, out="contact.png", T=320, cols=5):
    rows = (len(names) + cols - 1) // cols
    sh = np.zeros((rows * T, cols * T, 4), np.float32)
    sh[..., 3] = 1
    chk = ((np.arange(T)[:, None] // 16 + np.arange(T)[None, :] // 16) % 2) * 0.3 + 0.5
    for i, n in enumerate(names):
        img = bpy.data.images.load(os.path.join(TEX, n))
        w, h = img.size
        a = np.empty(w * h * 4, np.float32)
        img.pixels.foreach_get(a)
        a = a.reshape(h, w, 4)
        s = a[(np.arange(T) * h // T)][:, (np.arange(T) * w // T)]
        s[..., :3] = s[..., :3] * s[..., 3:4] + chk[..., None] * (1 - s[..., 3:4])
        r, c = rows - 1 - i // cols, i % cols
        sh[r * T:(r + 1) * T, c * T:(c + 1) * T, :3] = s[..., :3]
        bpy.data.images.remove(img)
    o = bpy.data.images.new("contact", cols * T, rows * T)
    o.pixels.foreach_set(sh.ravel())
    o.filepath_raw = os.path.join(TEX, "..", out)
    o.file_format = "PNG"
    o.save()
    bpy.data.images.remove(o)
