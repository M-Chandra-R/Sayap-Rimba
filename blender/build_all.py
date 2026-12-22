# Regenerates every game asset: textures -> flora/rocks -> LODs -> terrain -> bird/items -> public/.
# Run: blender --background --python blender/build_all.py   (or exec it from Blender's Python console)
import os, sys, shutil, runpy, time

HERE = os.path.dirname(os.path.abspath(__file__)) if "__file__" in globals() else \
    r"C:\Users\Chandra.Ramadhan\Documents\playground\3d-game\blender"
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)


def step(name, fn):
    t = time.time()
    fn()
    print(f"[build] {name} {time.time() - t:.1f}s")


def main():
    tex = runpy.run_path(os.path.join(HERE, "texgen.py"))
    step("textures", tex["run_all"])
    step("flora + rocks", lambda: runpy.run_path(os.path.join(HERE, "flora.py"))["build"](export=True))
    step("LODs", lambda: runpy.run_path(os.path.join(HERE, "lod.py"))["build"](export=True))
    step("terrain", lambda: runpy.run_path(os.path.join(HERE, "terrain.py"))["build"](export=True))
    step("bird + items", lambda: runpy.run_path(os.path.join(HERE, "bird.py"))["build"](export=True))
    step("weapons + loot", lambda: runpy.run_path(os.path.join(HERE, "weapons.py"))["build"](export=True))
    # terrain layers + water normals are loaded directly by three.js
    dst = os.path.join(ROOT, "public", "textures")
    os.makedirs(dst, exist_ok=True)
    for f in ("ground_litter_col.jpg", "ground_litter_nrm.jpg", "ground_moss_col.jpg", "ground_moss_nrm.jpg",
              "rock_col.jpg", "rock_nrm.jpg", "ground_mud_col.png", "ground_mud_nrm.jpg", "water_nrm.jpg"):
        shutil.copy2(os.path.join(HERE, "textures", f), os.path.join(dst, f))
    print("[build] done")


main()
