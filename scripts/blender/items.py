"""
STRANDED: BELOW ZERO -- five small carried items, built in Blender from code with the helpers of
props.py (bmesh parts, procedural Cycles materials baked to one atlas per model, glTF export,
gltfpack), exactly like hatchet.py. Generic designs: no manufacturer's product is reproduced and
nothing carries a logo, brand, marking or readable text. No external textures, scans or downloads.

  water   water_bottle.glb  A one-litre insulated stainless vacuum bottle standing upright (0.25 m):
                            a straight body (r = 0.038 m from z = 0.02 to 0.18, where the hand closes)
                            in dark slate blue-grey powder coat with orange-peel texture, scuffs,
                            scratches and chips down to the steel; brushed steel at the base band, the
                            bottom and the neck rim; a short shoulder; a black ribbed screw cap with a
                            flexible carry loop.
  stove   camp_stove.glb    An upright canister stove with a pot on it (0.24 m): a muted olive
                            butane/propane canister (r = 0.055 m, straight from z = 0.01 to 0.09) with
                            rolled seams and a tinplate dome; a brass valve body with a folding wire
                            valve key, a burner head with a ring of ports and three serrated folding
                            pot supports, all heat-tinted; a dented, sooty aluminium pot (r = 0.072 m,
                            underside at z = 0.146) with a rolled rim, a lid with a knob and a folding
                            wire bail hanging against its side.
  fuel    fuel_can.glb      A steel jerry-style fuel can (0.33 x 0.165 x 0.38 m to the shoulder, 0.44 m
                            to the handles): worn red enamel with chips, scratches, grime and rust at
                            the seams; X-pressed panels on both broad faces; a weld bead round the
                            perimeter; three side-by-side carry handles on pressed posts; a spout with
                            a hinged cam-lever cap on the top corner.
  meat    meat_bag.glb      Raw meat in a cloth game bag lying on the ground (0.34 x 0.24 x 0.16 m):
                            lumpy where the cuts press against the cloth, flattened underneath; loose
                            off-white cotton weave; blood soaking through from below and in patches;
                            the neck gathered and tied with a cord, the loose end flopped to one side.
  cooked  cooked_meat.glb   A roasted joint of game meat on its side (0.20 x 0.12 x 0.08 m): browned,
                            crackled crust with charred spots and a little glossy fat, one end cut
                            clean showing the inside cooked through (even grey-brown, muscle-fibre
                            grain, no pink anywhere).

Runs headless only (Blender 5.x):

    blender --background --factory-startup --python scripts/blender/items.py -- water stove
    blender --background --factory-startup --python scripts/blender/items.py -- fuel --quick
    blender --background --factory-startup --python scripts/blender/items.py -- --preview meat cooked

With no names, all five are processed. A build bakes, exports assets-src/props/export/<file>_raw.glb,
compresses it with the repo's gltfpack to assets-src/props/out/<file>.glb and saves
assets-src/props/<file>.blend. It does not copy anything into public/. `--quick` skips baking and
renders the procedural materials (for checking proportions). `--preview` imports the compressed GLB
into a fresh scene, prints the node contract, bounds (three.js axes) and triangle counts, and renders
EEVEE previews to assets-src/props/preview/<file>_*.png.

Coordinates (Blender): Z up, metres, every model resting on z = 0 and centred on the origin in X/Y.
The glTF exporter makes Blender Z the three.js Y and Blender -Y the three.js +Z.

Exported node contract (one root per file, at the world origin, body mesh parented under it, one
material per model named like the file, with baked base colour, ORM and normal maps):
  water_bottle.glb   water_bottle -> water_bottle_body
  camp_stove.glb     camp_stove   -> camp_stove_body
  fuel_can.glb       fuel_can     -> fuel_can_body, handle (empty at the centre of the middle handle bar)
  meat_bag.glb       meat_bag     -> meat_bag_body, neck (empty at the cord tie)
  cooked_meat.glb    cooked_meat  -> cooked_meat_body
"""
import os, sys, math, random
import bpy, bmesh
import numpy as np
from mathutils import Vector, Matrix
from mathutils import noise as mnoise

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import props as K  # noqa: E402  (shared helpers; props.py's own __main__ does not run on import)
from props import (G, new_mat, part, frame, bm_box, bm_cyl, bm_lathe, bm_prism, bm_tube,  # noqa: E402
                   rounded_path, grid_box, join, empty, tri_count, cycles_setup, bake_group,
                   export_glb, gltfpack, preview_rig, render_shots, verify_scene, import_glb, reset,
                   PARTS, D2R, sh_steel, sh_plastic, sh_rubber, sh_simple, scale_col, RUST_D, RUST_L,
                   GRIME)

QUICK = '--quick' in sys.argv

_set_bake_mode = K.set_bake_mode


def set_bake_mode_fast(mat, mode):
    """props.set_bake_mode, plus: for the normal pass, cut the colour/roughness/metal graphs off the
    Principled BSDF (only its Normal input matters there), so their AO and bevel nodes are not traced
    for every sample. The procedural materials are replaced by the baked ones afterwards anyway."""
    _set_bake_mode(mat, mode)
    if mode == 'normal':
        P = K.MATINFO[mat.name]['P']
        for nm in ('Base Color', 'Roughness', 'Metallic'):
            for l in list(P.inputs[nm].links):
                mat.node_tree.links.remove(l)


K.set_bake_mode = set_bake_mode_fast     # bake_pass looks it up in props' namespace (this process only)
_bake_pass = K.bake_pass


def bake_pass_fast(ob, mats, mode, size, samples, noncolor):
    """props.bake_pass with fewer samples for the normal pass (the 2x supersampling averages the rest)."""
    return _bake_pass(ob, mats, mode, size, min(samples, 12) if mode == 'normal' else samples, noncolor)


K.bake_pass = bake_pass_fast


def sstep(e0, e1, x):
    t = min(1.0, max(0.0, (x - e0) / (e1 - e0)))
    return t * t * (3 - 2 * t)


# --------------------------------------------------------------------------
# geometry helpers
# --------------------------------------------------------------------------
def bm_loft(rings, cap0=None, cap1=None):
    """Quad surface through rings of points (same count). A cap is None, 'ngon', or ('fan', apex)."""
    bm = bmesh.new()
    V = [[bm.verts.new(p) for p in r] for r in rings]
    n = len(V[0])
    for i in range(len(V) - 1):
        A, B = V[i], V[i + 1]
        for j in range(n):
            k = (j + 1) % n
            bm.faces.new((A[j], A[k], B[k], B[j]))
    for cap, ring in ((cap0, V[0]), (cap1, V[-1])):
        if cap == 'ngon':
            bm.faces.new(ring)
        elif isinstance(cap, tuple) and cap[0] == 'fan':
            c = bm.verts.new(cap[1])
            for j in range(n):
                bm.faces.new((ring[j], ring[(j + 1) % n], c))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return bm


def path_frames(P, up=(0, 0, 1)):
    """Tangent t, 'up' axis u (world up projected off t) and side axis v = t x u at each path point."""
    P = [Vector(p) for p in P]
    n = len(P)
    Z = Vector(up)
    out = []
    for i in range(n):
        if i == 0:
            t = P[1] - P[0]
        elif i == n - 1:
            t = P[-1] - P[-2]
        else:
            t = (P[i + 1] - P[i]).normalized() + (P[i] - P[i - 1]).normalized()
        t.normalize()
        u = Z - t * Z.dot(t)
        u.normalize()
        out.append((t, u, t.cross(u)))
    return P, out


def sweep(path, prof, segs, cap0=None, cap1=None):
    """Sweep a cross-section along a path: prof(i, theta) -> (side, up) offsets in the ring plane."""
    P, F = path_frames(path)
    rings = []
    for i, (p, (t, u, v)) in enumerate(zip(P, F)):
        ring = []
        for j in range(segs):
            a, b = prof(i, 2 * math.pi * j / segs)
            ring.append(p + v * a + u * b)
        rings.append(ring)
    return bm_loft(rings, cap0, cap1)


def circle_pts(c, t, r, n):
    """n points of a circle of radius r about centre c, in the plane normal to t."""
    t = Vector(t).normalized()
    a = Vector((0, 0, 1)) if abs(t.z) < 0.9 else Vector((1, 0, 0))
    u = (a - t * a.dot(t)).normalized()
    v = t.cross(u)
    return [Vector(c) + (u * math.cos(2 * math.pi * k / n) + v * math.sin(2 * math.pi * k / n)) * r
            for k in range(n)]


def add_mat(ob, mat, pred):
    """Append a material to a part and give it the polygons for which pred(polygon) is true."""
    me = ob.data
    me.materials.append(mat)
    idx = len(me.materials) - 1
    for p in me.polygons:
        if pred(p):
            p.material_index = idx


def inset_columns(bm, rmin, z0, z1, segs, f, every=2, which=(1,)):
    """Knurl / grip ribs on a lathe: pull alternate columns of verts (r > rmin, z0 < z < z1) inward."""
    for v in bm.verts:
        r = math.hypot(v.co.x, v.co.y)
        if r > rmin and z0 < v.co.z < z1:
            k = int(round((math.atan2(v.co.y, v.co.x) + math.pi) / (2 * math.pi) * segs)) % every
            if k in which:
                v.co.x *= f
                v.co.y *= f


# --------------------------------------------------------------------------
# procedural materials (linear RGB), baked
# --------------------------------------------------------------------------
def scratch_lines(g, lc, s, width=0.010):
    """Thin wandering scratch lines in three directions (contours of stretched noise)."""
    x, y, z = g.sep(lc)

    def lines(vec):
        return g.smooth(width, 0.0, g.absf(g.sub(g.noise(vec, 1.0, 2, 0.5), 0.5)))
    s1 = lines(g.comb(g.mul(x, 30 * s), g.mul(y, 30 * s), g.mul(z, 420 * s)))
    s2 = lines(g.comb(g.mul(g.add(x, z), 260 * s), g.mul(y, 260 * s), g.mul(g.sub(x, z), 24 * s)))
    s3 = lines(g.comb(g.mul(x, 360 * s), g.mul(y, 360 * s), g.mul(z, 28 * s)))
    return g.add(g.add(s1, g.mul(s2, 0.8)), g.mul(s3, 0.6))


def sh_enamel(name, base, fade, chip=1.0, rust=1.0, grime=1.0, primer=(0.10, 0.10, 0.095), gloss=0.5,
              s=1.0, low=0.10, crevice=0.0, scratch=1.0, bump=0.0012, extra_height=None):
    """Worn enamel (after props.sh_paint, with a scale factor `s` for small objects): mottled, faded on
    top, chipped edges with primer and steel or rust, scratches, rust streaks and crevice rust, grime in
    cavities and low down."""
    g = G(new_mat(name))
    lc = g.attr_vec('lc'); pid = g.attr_fac('pid')
    P = g.geo('Position')
    px, py, pz = g.sep(P)
    nz = g.sep(g.geo('Normal'))[2]
    edge = g.mx(g.edge(0.003, 9), g.smooth(0.3, 0.8, g.convex(0.0025, 2.5)))
    ao = g.ao(0.05)
    mott = g.noise(lc, 3.5 * s, 5, 0.62)
    fine = g.noise(lc, 70 * s, 4, 0.5)
    v = g.add(g.add(0.5, g.mul(g.sub(mott, 0.5), 1.2)), g.mul(g.sub(pid, 0.5), 0.3))
    col = g.mix(v, scale_col(base, 0.82), scale_col(base, 1.16))
    up = g.smooth(0.15, 0.95, nz)
    fade_f = g.clamp01(g.mul(up, g.add(0.2, g.mul(g.noise(lc, 7 * s, 4, 0.6), 0.6))))
    col = g.mix(fade_f, col, fade)
    cn = g.noise(lc, 26 * s, 9, 0.68)
    flat = g.mul(g.smooth(0.60, 0.70, g.noise(lc, 9 * s, 3, 0.5)), 0.12 * chip)
    cv = g.add(g.add(cn, g.mul(edge, 0.34 * chip)), flat)
    t = 0.78 - 0.07 * chip
    chip_o = g.smooth(t - 0.012, t - 0.004, cv)
    chip_i = g.smooth(t + 0.004, t + 0.02, cv)
    patch = g.smooth(0.45, 0.68, g.noise(lc, 5 * s, 3, 0.5))
    scr = g.clamp01(g.mul(scratch_lines(g, lc, s), g.mul(patch, scratch)))
    rn = g.noise(lc, 90 * s, 5, 0.6)
    rustc = g.mix(g.smooth(0.35, 0.7, rn), RUST_D, RUST_L)
    steel_m = g.mul(chip_i, g.smooth(0.55, 0.62, g.noise(lc, 14 * s, 3, 0.5)))
    core = g.mix(steel_m, rustc, (0.21, 0.205, 0.20))
    col = g.mix(g.mul(chip_o, 0.85), col, primer)
    col = g.mix(chip_i, col, core)
    col = g.mix(g.mul(scr, 0.6), col, scale_col(fade, 1.3))
    sn = g.noise(g.vscale(P, (34 * s, 34 * s, 1.6 * s)), 1.0, 3, 0.5)
    side = g.smooth(0.85, 0.35, g.absf(nz))
    streak = g.mul(g.mul(g.smooth(0.57, 0.70, sn), side), 0.6 * rust)
    streak = g.mul(streak, g.smooth(0.35, 0.65, g.noise(lc, 2.2 * s, 2, 0.5)))
    col = g.mix(streak, col, scale_col(RUST_L, 0.8))
    cr = None
    if crevice > 0:
        cr = g.mul(g.smooth(0.8, 0.4, ao), g.smooth(0.35, 0.6, g.noise(lc, 40 * s, 4, 0.6)))
        cr = g.clamp01(g.mul(cr, 1.6 * crevice))
        col = g.mix(cr, col, rustc)
    lowm = g.smooth(low, 0.0, pz)
    gr = g.add(g.mul(g.pow(g.one_minus(ao), 1.3), 1.1 * grime), g.mul(lowm, 0.5 * grime))
    gr = g.mul(gr, g.add(0.55, g.mul(g.noise(lc, 9 * s, 4, 0.6), 0.9)))
    smudge = g.mul(g.smooth(0.66, 0.78, g.noise(lc, 5 * s, 6, 0.7)), 0.4 * grime)
    grm = g.clamp01(g.add(gr, smudge))
    col = g.mix(grm, col, GRIME)
    col = g.mix(g.mul(fine, 0.06), col, (0.0, 0.0, 0.0))
    rough = g.add(g.lerp(fade_f, 1.0 - gloss * 0.8, 0.75), g.mul(g.sub(fine, 0.5), 0.12))
    rough = g.lerp(scr, rough, 0.72)
    rough = g.lerp(chip_o, rough, 0.6)
    rough = g.lerp(chip_i, rough, g.lerp(steel_m, 0.88, 0.38))
    rough = g.lerp(grm, rough, 0.72)
    if cr is not None:
        rough = g.lerp(cr, rough, 0.9)
    metal = g.mul(steel_m, 0.95)
    height = g.add(g.mul(chip_o, -0.5), g.mul(chip_i, -0.7))
    height = g.add(height, g.mul(g.mul(chip_i, g.one_minus(steel_m)), g.mul(rn, 0.6)))
    height = g.add(height, g.add(g.mul(fine, 0.12), g.mul(scr, -0.35)))
    if extra_height is not None:
        height = g.add(height, extra_height(g, lc))
    return g.finish(col, rough, metal, height, bump, ao)


# ---- water bottle ----------------------------------------------------------
WB_COAT_Z0, WB_COAT_Z1 = 0.0181, 0.2086       # powder coat between these heights; steel outside


def sh_bottle(name):
    """Powder-coated stainless vacuum bottle: dark slate blue-grey coat with orange-peel texture and
    speckle, abraded patches and scratches, chips down to the steel at the coat's edges and from knocks;
    brushed steel (spun circumferentially) at the base band, the bottom and the neck rim."""
    g = G(new_mat(name))
    lc = g.attr_vec('lc')
    x, y, z = g.sep(lc)
    nz = g.sep(g.geo('Normal'))[2]
    ao = g.ao(0.02)
    coat = g.mul(g.smooth(WB_COAT_Z0 - 0.0003, WB_COAT_Z0 + 0.0003, z),
                 g.smooth(WB_COAT_Z1 + 0.0003, WB_COAT_Z1 - 0.0003, z))
    coat = g.mul(coat, g.smooth(-0.8, -0.5, nz))
    edge = g.mx(g.edge(0.0015, 8), g.smooth(0.3, 0.8, g.convex(0.0015, 2.5)))
    bnd = g.add(g.smooth(0.005, 0.0, g.absf(g.sub(z, WB_COAT_Z0))),
                g.smooth(0.005, 0.0, g.absf(g.sub(z, WB_COAT_Z1))))
    cn = g.noise(lc, 150, 7, 0.68)
    knocks = g.smooth(0.64, 0.70, g.noise(lc, 18, 3, 0.5))
    cv = g.add(g.add(cn, g.mul(edge, 0.26)), g.add(g.mul(bnd, 0.17), g.mul(knocks, 0.12)))
    chip_o = g.mul(g.smooth(0.712, 0.718, cv), coat)
    chip = g.mul(g.smooth(0.722, 0.735, cv), coat)
    patch = g.smooth(0.50, 0.70, g.noise(lc, 9, 3, 0.5))
    scr = g.clamp01(g.mul(scratch_lines(g, lc, 2.6, 0.012), g.add(0.45, patch)))
    deep = g.mul(scr, g.smooth(0.62, 0.70, g.noise(lc, 40, 3, 0.5)))
    rub = g.mul(g.smooth(0.45, 0.75, g.noise(lc, 6, 4, 0.6)),
                g.add(g.smooth(0.07, 0.03, z), g.mul(g.smooth(0.08, 0.14, z), g.smooth(0.17, 0.13, z))))
    base = (0.080, 0.144, 0.181)                 # sRGB #506a76
    mott = g.noise(lc, 9, 4, 0.6)
    peel = g.noise(lc, 650, 3, 0.55)
    speck = g.smooth(0.70, 0.78, g.noise(lc, 1400, 2, 0.5))
    col = g.mix(mott, scale_col(base, 0.92), scale_col(base, 1.07))
    col = g.mix(g.mul(speck, 0.10), col, scale_col(base, 1.25))
    col = g.mix(g.mul(rub, 0.55), col, (0.14, 0.18, 0.20))
    col = g.mix(g.mul(scr, 0.8), col, (0.25, 0.28, 0.30))
    col = g.mix(g.mul(chip_o, 0.8), col, (0.22, 0.25, 0.27))
    col = g.mix(g.clamp01(g.mul(g.one_minus(ao), 1.2)), col, (0.025, 0.03, 0.033))
    brush = g.noise(g.vscale(lc, (40, 40, 4500)), 1, 2, 0.5)
    stl = g.mix(brush, (0.42, 0.42, 0.43), (0.53, 0.53, 0.54))
    stl = g.mix(g.mul(g.smooth(0.6, 0.75, g.noise(lc, 60, 4, 0.6)), 0.45), stl, (0.16, 0.155, 0.15))
    stl = g.mix(g.clamp01(g.mul(g.one_minus(ao), 1.5)), stl, (0.05, 0.05, 0.05))
    show = g.clamp01(g.mul(coat, g.one_minus(g.clamp01(g.add(chip, deep)))))
    col = g.mix(show, stl, col)
    rough_c = g.add(g.add(0.52, g.mul(peel, 0.12)), g.add(g.mul(rub, 0.12), g.mul(scr, 0.1)))
    rough_s = g.add(0.24, g.mul(brush, 0.12))
    rough = g.lerp(show, rough_s, rough_c)
    metal = g.lerp(show, 1.0, 0.0)
    height = g.add(g.mul(peel, g.mul(show, 0.45)), g.mul(chip, -1.0))
    height = g.add(height, g.add(g.mul(scr, -0.25), g.mul(brush, g.mul(g.one_minus(coat), 0.08))))
    return g.finish(col, rough, metal, height, 0.0003, ao)


# ---- stove ------------------------------------------------------------------
def sh_heat(name):
    """Stainless stove steel: heat tint (straw, bronze, violet, blue) towards the burner, soot on top,
    the dark ring of burner ports."""
    g = G(new_mat(name))
    lc = g.attr_vec('lc')
    px, py, pz = g.sep(g.geo('Position'))
    nz = g.sep(g.geo('Normal'))[2]
    r = g.math('SQRT', g.add(g.mul(px, px), g.mul(py, py)))
    ao = g.ao(0.015)
    n = g.noise(lc, 400, 4, 0.6)
    col = g.mix(n, (0.30, 0.30, 0.29), (0.46, 0.46, 0.45))
    hv = g.add(g.remap(r, 0.050, 0.016, 0.0, 1.0), g.mul(g.sub(g.noise(lc, 120, 3, 0.5), 0.5), 0.25))
    hv = g.mul(hv, g.smooth(0.120, 0.127, pz))
    tint = g.ramp(hv, [(0.0, (0.40, 0.40, 0.39)), (0.30, (0.42, 0.32, 0.13)), (0.52, (0.27, 0.13, 0.055)),
                       (0.70, (0.13, 0.07, 0.17)), (0.86, (0.07, 0.09, 0.15)), (1.0, (0.06, 0.06, 0.07))])
    col = g.mix(g.smooth(0.05, 0.25, hv), col, tint)
    soot = g.mul(g.mul(g.smooth(0.2, 0.9, nz), g.smooth(0.3, 0.8, hv)),
                 g.smooth(0.35, 0.6, g.noise(lc, 200, 4, 0.6)))
    col = g.mix(g.mul(soot, 0.7), col, (0.012, 0.011, 0.010))
    a = g.math('ARCTAN2', py, px)
    ports = g.mul(g.mul(g.smooth(0.0009, 0.0004, g.absf(g.sub(pz, 0.1348))), g.smooth(0.0192, 0.0198, r)),
                  g.mul(g.smooth(0.0210, 0.0204, r),
                        g.smooth(0.30, 0.18, g.absf(g.sub(g.frac(g.div(g.mul(a, 28.0), 2 * math.pi)), 0.5)))))
    ports = g.clamp01(ports)
    col = g.mix(ports, col, (0.004, 0.004, 0.004))
    col = g.mix(g.clamp01(g.mul(g.one_minus(ao), 1.3)), col, (0.03, 0.028, 0.026))
    rough = g.lerp(soot, g.lerp(g.smooth(0.1, 0.6, hv), g.add(0.30, g.mul(n, 0.12)), 0.45), 0.85)
    rough = g.lerp(ports, rough, 0.9)
    metal = g.lerp(g.clamp01(g.add(soot, ports)), 0.92, 0.1)
    height = g.add(g.mul(n, 0.2), g.mul(ports, -1.0))
    return g.finish(col, rough, metal, height, 0.0004, ao)


def sh_pot(name):
    """Thin spun aluminium cook pot: dull oxidised metal with spinning lines and scuffs, black soot from
    the flame on the bottom and licking up the wall, rubbed bright on the rim and the bottom corner,
    water-spot stains on the lid."""
    g = G(new_mat(name))
    lc = g.attr_vec('lc')
    P = g.geo('Position')
    px, py, pz = g.sep(P)
    nz = g.sep(g.geo('Normal'))[2]
    ao = g.ao(0.02)
    cvx = g.mx(g.edge(0.0015, 8), g.smooth(0.3, 0.8, g.convex(0.0015, 2.5)))
    mott = g.noise(lc, 25, 4, 0.6)
    spin = g.noise(g.vscale(lc, (40, 40, 3000)), 1, 2, 0.5)
    alu = g.mix(mott, (0.24, 0.24, 0.235), (0.36, 0.36, 0.35))
    alu = g.mix(g.mul(spin, 0.35), alu, (0.44, 0.44, 0.43))
    scr = g.clamp01(g.mul(scratch_lines(g, lc, 3.0, 0.012), g.smooth(0.4, 0.7, g.noise(lc, 8, 3, 0.5))))
    alu = g.mix(g.mul(scr, 0.6), alu, (0.62, 0.62, 0.61))
    spots = g.mul(g.smooth(0.60, 0.66, g.noise(lc, 30, 4, 0.6)), g.smooth(0.2, 0.9, nz))
    alu = g.mix(g.mul(spots, 0.5), alu, (0.22, 0.21, 0.19))
    lick = g.noise(g.vscale(P, (45, 45, 16)), 1, 5, 0.62)
    sh = g.smooth(0.180, 0.149, g.add(pz, g.mul(g.sub(lick, 0.5), 0.045)))
    blot = g.mul(g.smooth(0.58, 0.72, g.noise(lc, 11, 5, 0.65)), g.smooth(0.205, 0.165, pz))
    soot = g.clamp01(g.mul(g.add(sh, g.mul(blot, 0.8)), g.add(0.7, g.mul(g.noise(lc, 30, 4, 0.6), 0.6))))
    soot = g.clamp01(g.add(soot, g.smooth(-0.3, -0.7, nz)))
    soot = g.mul(soot, g.one_minus(g.mul(cvx, g.smooth(0.4, 0.6, g.noise(lc, 60, 3, 0.5)))))
    tint = g.mul(g.mul(sh, g.one_minus(soot)), 1.6)
    alu = g.mix(g.clamp01(tint), alu, (0.16, 0.11, 0.06))
    sc = g.mix(g.noise(lc, 120, 4, 0.6), (0.010, 0.009, 0.008), (0.035, 0.031, 0.027))
    col = g.mix(soot, alu, sc)
    col = g.mix(g.clamp01(g.mul(g.one_minus(ao), 1.2)), col, (0.03, 0.028, 0.026))
    rough = g.lerp(soot, g.add(g.add(0.40, g.mul(mott, 0.15)), g.mul(scr, -0.1)), 0.93)
    metal = g.lerp(soot, 0.92, 0.08)
    height = g.add(g.mul(spin, 0.12), g.mul(soot, g.mul(g.noise(lc, 300, 4, 0.6), 0.5)))
    return g.finish(col, rough, metal, height, 0.0005, ao)


# ---- meat bag ------------------------------------------------------------------
def weave2d(g, a, b, cell):
    """Plain weave in the (a, b) plane: returns (thread height, open-hole mask)."""
    u = g.div(a, cell)
    v = g.div(b, cell)
    chk = g.absf(g.math('MODULO', g.add(g.math('FLOOR', u), g.math('FLOOR', v)), 2.0))
    tu = g.sin(g.mul(g.frac(u), math.pi))
    tv = g.sin(g.mul(g.frac(v), math.pi))
    h = g.lerp(chk, g.mul(tv, g.add(0.55, g.mul(tu, 0.45))), g.mul(tu, g.add(0.55, g.mul(tv, 0.45))))
    hole = g.smooth(0.70, 0.93, g.mul(g.one_minus(tu), g.one_minus(tv)))
    return h, hole


def sh_gamebag(name):
    """Loose cotton game bag: off-white open plain weave (triplanar), meat showing dark in the holes,
    dirt; blood soaking up from the bottom and in patches, dark red-brown, wetter (darker, smoother)
    in the middle of a stain with a darker tide line at its edge."""
    g = G(new_mat(name))
    lc = g.attr_vec('lc')
    x, y, z = g.sep(lc)
    nx, ny, nz = g.sep(g.geo('Normal'))
    ao = g.ao(0.03)
    wv = g.vscale(g.noise(g.vscale(lc, 1.0), 260, 2, 0.5, color=True), 0.0007)
    wx_, wy_, wz_ = g.sep(g.vmath('ADD', lc, wv))
    cell = 0.0025
    hx, ox = weave2d(g, wy_, wz_, cell)
    hy, oy = weave2d(g, wx_, wz_, cell)
    hz, oz = weave2d(g, wx_, wy_, cell)
    ax, ay, az = g.pow(g.absf(nx), 4.0), g.pow(g.absf(ny), 4.0), g.pow(g.absf(nz), 4.0)
    sw = g.add(g.add(ax, ay), g.add(az, 1e-4))
    h = g.div(g.add(g.add(g.mul(hx, ax), g.mul(hy, ay)), g.mul(hz, az)), sw)
    hole = g.div(g.add(g.add(g.mul(ox, ax), g.mul(oy, ay)), g.mul(oz, az)), sw)
    slub = g.noise(g.vscale(lc, (600, 600, 600)), 1, 2, 0.5)
    base = (0.50, 0.465, 0.39)
    col = g.mix(g.noise(lc, 7, 4, 0.6), scale_col(base, 0.88), scale_col(base, 1.06))
    col = g.mix(g.mul(g.one_minus(h), 0.30), col, scale_col(base, 0.66))
    col = g.mix(g.mul(slub, 0.18), col, scale_col(base, 1.15))
    dirt = g.mul(g.smooth(0.50, 0.75, g.noise(lc, 6, 5, 0.65)), 0.45)
    col = g.mix(dirt, col, (0.22, 0.18, 0.12), 'MULTIPLY')
    col = g.mix(g.mul(g.smooth(0.45, 0.7, g.noise(lc, 2.5, 3, 0.5)), 0.35), col, (0.45, 0.38, 0.24), 'MULTIPLY')
    # blood
    P = g.geo('Position')
    pz = g.sep(P)[2]
    px, py = g.sep(P)[0], g.sep(P)[1]
    ell = g.math('SQRT', g.add(g.pow(g.div(g.sub(px, -0.03), 0.15), 2.0), g.pow(g.div(py, 0.12), 2.0)))
    soak = g.noise(lc, 5, 4, 0.6)
    hz = g.add(pz, g.mul(g.sub(g.noise(lc, 3.0, 4, 0.6), 0.5), 0.16))
    hz = g.add(hz, g.mul(g.sub(g.noise(g.vscale(lc, (14, 14, 3)), 1, 3, 0.5), 0.5), 0.06))
    below = g.add(g.smooth(0.090, 0.0, hz), g.mul(g.smooth(-0.3, -0.85, nz), 0.35))
    below = g.mul(below, g.smooth(1.40, 1.12, ell))
    pat = g.smooth(0.55, 0.68, g.noise(g.vmath('ADD', lc, (3.1, 1.7, 0.0)), 2.2, 3, 0.55))
    field = g.add(g.add(g.mul(below, 0.62), g.mul(g.sub(soak, 0.5), 0.6)), g.mul(pat, 0.75))
    field = g.add(field, g.mul(g.sub(slub, 0.5), 0.08))
    field = g.add(field, g.mul(g.attr_fac('blood'), g.add(0.75, g.mul(g.sub(soak, 0.5), 1.4))))
    halo = g.smooth(0.22, 0.42, field)
    stain = g.smooth(0.38, 0.50, field)
    wet = g.smooth(0.55, 0.85, field)
    tide = g.mul(g.smooth(0.37, 0.42, field), g.smooth(0.52, 0.44, field))
    blood = g.mix(wet, (0.105, 0.030, 0.016), (0.052, 0.006, 0.004))
    col = g.mix(g.mul(halo, 0.45), col, (0.36, 0.20, 0.15), 'MULTIPLY')
    col = g.mix(g.mul(stain, 0.92), col, blood)
    col = g.mix(g.mul(tide, 0.6), col, (0.045, 0.014, 0.008))
    meat = g.mix(stain, (0.10, 0.025, 0.018), (0.04, 0.006, 0.004))
    col = g.mix(g.mul(hole, 0.85), col, meat)
    col = g.mix(g.clamp01(g.mul(g.one_minus(ao), 1.2)), col, (0.03, 0.012, 0.008))
    rough = g.add(0.93, g.mul(h, -0.05))
    rough = g.lerp(stain, rough, g.lerp(wet, 0.78, 0.42))
    height = g.add(g.mul(h, 0.9), g.mul(hole, -0.6))
    height = g.add(height, g.mul(g.noise(lc, 70, 4, 0.6), 1.2))
    return g.finish(col, rough, 0.0, height, 0.0004, ao)


def sh_cord(name):
    """Natural hemp cord: twisted fibres, darker where blood has wicked into it."""
    g = G(new_mat(name))
    lc = g.attr_vec('lc')
    pz = g.sep(g.geo('Position'))[2]
    ao = g.ao(0.01)
    f = g.noise(g.vscale(lc, (900, 900, 900)), 1, 3, 0.6)
    tw = g.noise(g.vscale(lc, (260, 260, 260)), 1, 2, 0.5)
    col = g.mix(g.add(g.mul(f, 0.6), g.mul(tw, 0.4)), (0.18, 0.12, 0.06), (0.36, 0.27, 0.15))
    stain = g.mul(g.smooth(0.05, 0.02, pz), g.smooth(0.4, 0.6, g.noise(lc, 80, 3, 0.5)))
    col = g.mix(g.mul(stain, 0.8), col, (0.09, 0.02, 0.012))
    col = g.mix(g.clamp01(g.mul(g.one_minus(ao), 1.2)), col, (0.03, 0.02, 0.012))
    return g.finish(col, g.add(0.85, g.mul(f, 0.1)), 0.0, g.add(g.mul(f, 0.6), g.mul(tw, 0.6)), 0.0004, ao)


# ---- cooked meat ----------------------------------------------------------------
def sh_crust(name):
    """Roast crust: golden to mahogany brown, crackled, blistered, charred high spots, a little glossy
    rendered fat, paler and greasy where it lay in the pan."""
    g = G(new_mat(name))
    lc = g.attr_vec('lc')
    nz = g.sep(g.geo('Normal'))[2]
    ao = g.ao(0.015)
    cvx = g.smooth(0.25, 0.7, g.convex(0.004, 2.5))
    n1 = g.noise(lc, 28, 6, 0.62)
    n2 = g.noise(lc, 75, 5, 0.6)
    n3 = g.noise(lc, 220, 4, 0.6)
    n4 = g.noise(lc, 520, 3, 0.55)
    col = g.ramp(g.add(g.mul(n1, 0.6), g.mul(n2, 0.4)),
                 [(0.30, (0.024, 0.009, 0.004)), (0.45, (0.055, 0.021, 0.008)), (0.58, (0.095, 0.040, 0.015)),
                  (0.72, (0.135, 0.062, 0.024))])
    col = g.mix(g.mul(cvx, 0.5), col, (0.035, 0.014, 0.006))
    warp = g.vmath('ADD', lc, g.vscale(g.noise(lc, 60, 2, 0.5, color=True), 0.004))
    crack_d = g.voronoi(warp, 75, 'DISTANCE_TO_EDGE', 'Distance', 0.8)
    crack = g.mul(g.smooth(0.045, 0.008, crack_d), g.smooth(0.50, 0.75, g.noise(lc, 12, 4, 0.6)))
    blist = g.voronoi(warp, 300, 'F1', 'Distance')
    col = g.mix(g.mul(crack, 0.6), col, (0.035, 0.013, 0.006))
    char = g.smooth(0.60, 0.68, g.add(g.noise(lc, 13, 6, 0.7), g.mul(cvx, 0.18)))
    char = g.clamp01(g.add(char, g.mul(g.smooth(0.5, 0.75, n2), g.mul(cvx, 0.6))))
    col = g.mix(char, col, g.mix(g.noise(lc, 300, 3, 0.5), (0.010, 0.007, 0.005), (0.03, 0.018, 0.010)))
    fat = g.mul(g.smooth(0.62, 0.70, g.noise(g.vmath('ADD', lc, (5.0, 2.0, 1.0)), 16, 4, 0.6)),
                g.smooth(-0.2, 0.5, nz))
    fat = g.mul(fat, g.one_minus(char))
    col = g.mix(g.mul(fat, 0.6), col, (0.22, 0.11, 0.038))
    under = g.smooth(-0.3, -0.75, nz)
    col = g.mix(g.mul(under, 0.6), col, (0.20, 0.10, 0.045))
    col = g.mix(g.clamp01(g.mul(g.one_minus(ao), 1.2)), col, (0.02, 0.009, 0.004))
    rough = g.add(0.30, g.add(g.mul(n2, 0.15), g.mul(n3, 0.2)))
    rough = g.lerp(char, rough, 0.78)
    rough = g.lerp(fat, rough, 0.12)
    rough = g.lerp(under, rough, 0.32)
    height = g.add(g.add(g.mul(n2, 0.6), g.mul(g.mul(blist, blist), -0.12)), g.mul(crack, -0.7))
    height = g.add(height, g.add(g.mul(n1, 0.5), g.add(g.mul(n3, 0.45), g.mul(n4, 0.25))))
    return g.finish(col, rough, 0.0, height, 0.0014, ao)


def sh_cutface(name):
    """Cut face of meat roasted all the way through: even grey-brown with muscle bundles separated by
    thin pale seams, fibre grain (fibre ends stippled, streaky where the cut runs oblique to a bundle),
    a slightly darker cooked band under the crust and the dark crust rim. Reads the `cut` attribute
    (distance from the edge of the cut face, metres). No pink anywhere."""
    g = G(new_mat(name))
    lc = g.attr_vec('lc')
    x, y, z = g.sep(lc)
    d = g.attr_fac('cut')
    ao = g.ao(0.01)
    warp = g.vmath('ADD', lc, g.vscale(g.noise(lc, 25, 4, 0.6, color=True), 0.02))
    e = g.voronoi(warp, 17, 'DISTANCE_TO_EDGE', 'Distance')
    cellc = g.sep(g.voronoi(warp, 17, 'F1', 'Color'))[0]
    seam = g.mul(g.smooth(0.028, 0.009, e), g.smooth(0.25, 0.5, g.noise(lc, 30, 3, 0.5)))
    fib = g.voronoi(lc, 1100, 'F1', 'Distance')
    gy = g.noise(g.comb(g.mul(x, 30), g.mul(y, 70), g.mul(z, 1300)), 1, 4, 0.6)
    gz = g.noise(g.comb(g.mul(x, 30), g.mul(y, 1300), g.mul(z, 70)), 1, 4, 0.6)
    grain = g.lerp(g.smooth(0.35, 0.65, cellc), gy, gz)
    stip = g.noise(lc, 1600, 2, 0.5)
    base = g.mix(g.noise(lc, 25, 3, 0.5), (0.150, 0.097, 0.060), (0.188, 0.124, 0.079))
    base = g.mix(g.mul(g.absf(g.sub(cellc, 0.5)), 0.5), base, (0.125, 0.080, 0.050))
    moist = g.smooth(0.55, 0.72, g.noise(lc, 12, 4, 0.6))
    base = g.mix(g.mul(moist, 0.5), base, (0.105, 0.066, 0.042))
    col = g.mix(g.mul(g.add(g.mul(grain, 0.8), g.mul(fib, 0.2)), 0.62), base, (0.088, 0.057, 0.037))
    col = g.mix(g.mul(g.smooth(0.55, 0.8, stip), 0.18), col, (0.21, 0.15, 0.10))
    col = g.mix(g.mul(seam, 0.45), col, (0.21, 0.165, 0.12))
    band = g.smooth(0.010, 0.003, d)
    col = g.mix(g.mul(band, 0.7), col, (0.085, 0.052, 0.034))
    rim = g.smooth(0.0032, 0.0018, d)
    col = g.mix(rim, col, (0.055, 0.022, 0.009))
    col = g.mix(g.clamp01(g.mul(g.one_minus(ao), 1.2)), col, (0.04, 0.028, 0.02))
    rough = g.add(0.55, g.mul(grain, 0.15))
    rough = g.lerp(moist, rough, 0.38)
    rough = g.lerp(seam, rough, 0.35)
    height = g.add(g.add(g.mul(grain, 0.7), g.mul(stip, 0.15)), g.mul(fib, 0.2))
    height = g.add(height, g.add(g.mul(seam, -0.7), g.mul(g.smooth(0.0, 0.03, e), 0.4)))
    return g.finish(col, rough, 0.0, height, 0.0005, ao)


# ==========================================================================
# 1. water bottle
# ==========================================================================
def build_water():
    M = dict(body=sh_bottle('wb_body'), cap=sh_plastic('wb_cap', (0.017, 0.017, 0.018), scuff=0.8),
             loop=sh_rubber('wb_loop', (0.018, 0.018, 0.019)))
    prof = [(0.0, 0.0032), (0.020, 0.0030), (0.027, 0.0022), (0.0305, 0.0009), (0.0335, 0.0), (0.0355, 0.0),
            (0.0367, 0.0008), (0.0374, 0.0024), (0.0375, 0.0045), (0.0375, 0.0170), (0.0377, 0.0176),
            (0.0380, 0.0181), (0.0380, 0.0200), (0.0380, 0.1000), (0.0380, 0.1800), (0.0380, 0.1860),
            (0.0376, 0.1920), (0.0364, 0.1975), (0.0343, 0.2020), (0.0315, 0.2055), (0.0291, 0.2074),
            (0.0277, 0.2084), (0.0270, 0.2090), (0.0266, 0.2098), (0.0266, 0.2163), (0.0270, 0.2168),
            (0.0270, 0.2176), (0.0255, 0.2180), (0.0, 0.2180)]
    bm, _ = bm_lathe(prof, 40)
    part('bottle', bm, frame(), M['body'], 'main', sharp=42)
    cprof = [(0.0, 0.2176), (0.0262, 0.2176), (0.0282, 0.2178), (0.0288, 0.2186), (0.0288, 0.2194),
             (0.0288, 0.2263), (0.0288, 0.2332), (0.0288, 0.2340), (0.0284, 0.2356), (0.0272, 0.2368),
             (0.0250, 0.2375), (0.0150, 0.2378), (0.0, 0.2380)]
    bm, _ = bm_lathe(cprof, 64)
    inset_columns(bm, 0.0286, 0.2190, 0.2336, 64, 0.958, every=4, which=(2, 3))
    part('cap', bm, frame(), M['cap'], 'main', sharp=50)
    part('loophub', bm_box(0.030, 0.011, 0.0048), frame((0, 0, 0.2376 + 0.0022)), M['cap'], 'main',
         bevel=0.0016, segs=2)
    path = [(0.0116 * math.cos(t), 0.0, 0.2386 + 0.0122 * math.sin(t)) for t in np.linspace(0, math.pi, 17)]
    part('loop', bm_tube(path, 0, flat=(0.0086, 0.0026)), frame(), M['loop'], 'main', sharp=60)
    return []


# ==========================================================================
# 2. canister stove with pot
# ==========================================================================
POT_Z0 = 0.1462         # pot underside (resting on the support teeth at 0.1460)
BAIL_ZP = 0.2140        # bail pivot height


def arm_outline():
    """Pot support arm in (radius, z): rising bottom edge, saw-toothed top edge at z 0.146."""
    pts = [(0.0220, 0.1274), (0.0560, 0.1388), (0.0576, 0.1404), (0.0576, 0.1460)]
    r, k = 0.0576 - 0.0015, 0
    while r > 0.0315:
        pts.append((r, 0.1448 if k % 2 == 0 else 0.1460))
        r -= 0.0015
        k += 1
    pts += [(0.0300, 0.1457), (0.0270, 0.1446), (0.0236, 0.1335), (0.0220, 0.1312)]
    return pts


def build_stove():
    M = dict(can=sh_enamel('cs_can', (0.062, 0.072, 0.044), (0.13, 0.14, 0.11), chip=0.75, rust=0.3,
                           grime=0.45, primer=(0.36, 0.36, 0.35), gloss=0.6, s=3.0, low=0.03, bump=0.0006),
             tin=sh_steel('cs_tin', (0.47, 0.47, 0.45), rust=0.12, rough0=0.32, metal0=0.95),
             brass=sh_steel('cs_brass', (0.42, 0.27, 0.09), rust=0.08, rough0=0.33, metal0=1.0),
             steel=sh_heat('cs_steel'), pot=sh_pot('cs_pot'),
             knob=sh_plastic('cs_knob', (0.02, 0.02, 0.02)),
             wire=sh_steel('cs_wire', (0.45, 0.44, 0.42), rust=0.15, rough0=0.36, metal0=0.9))
    I = frame()
    # canister: painted body with a rolled bottom seam, tinplate top seam and dome, valve seat
    prof = [(0.0, 0.0062), (0.042, 0.0042), (0.0490, 0.0024), (0.0515, 0.0006), (0.0535, 0.0),
            (0.0555, 0.0006), (0.0565, 0.0024), (0.0567, 0.0050), (0.0562, 0.0078), (0.0553, 0.0094),
            (0.0550, 0.0108), (0.0550, 0.0890), (0.0553, 0.0906), (0.0562, 0.0922), (0.0567, 0.0950),
            (0.0560, 0.0990), (0.0541, 0.1003), (0.0524, 0.0998), (0.0513, 0.0984),
            (0.0500, 0.0982), (0.0460, 0.1008), (0.0390, 0.1042), (0.0260, 0.1083),
            (0.0152, 0.1101), (0.0140, 0.1106), (0.0140, 0.1136), (0.0125, 0.1142), (0.0, 0.1142)]
    bm, _ = bm_lathe(prof, 32)
    can = part('canister', bm, I, M['can'], 'main', sharp=40)
    add_mat(can, M['tin'], lambda p: p.center.z > 0.0893)
    # brass valve body with a knurled collar, spindle and folding wire key
    vprof = [(0.0, 0.1140), (0.0136, 0.1140), (0.0141, 0.1146), (0.0141, 0.1152), (0.0141, 0.1198),
             (0.0136, 0.1204), (0.0112, 0.1210), (0.0104, 0.1216), (0.0104, 0.1248), (0.0092, 0.1256),
             (0.0, 0.1256)]
    bm, _ = bm_lathe(vprof, 24)
    inset_columns(bm, 0.0139, 0.1149, 0.1201, 24, 0.95)
    part('valve', bm, I, M['brass'], 'main', sharp=40)
    part('spindle', bm_cyl(0.0027, 0.0100, 10), frame((0.0142, 0, 0.1232), z=(1, 0, 0)), M['brass'], 'main',
         sharp=40)
    key = [(0.0186, -0.0034, 0.1232), (0.0240, -0.0060, 0.1224), (0.0440, -0.0095, 0.1196),
           (0.0505, -0.0060, 0.1188), (0.0505, 0.0060, 0.1188), (0.0440, 0.0095, 0.1196),
           (0.0240, 0.0060, 0.1224), (0.0186, 0.0034, 0.1232)]
    part('key', bm_tube(rounded_path(key, 0.004, 3), 0.0011, 6), I, M['wire'], 'main', sharp=60)
    # mixing tube, support base plate, burner head
    part('mixtube', bm_cyl(0.0060, 0.0062, 12, center=False), frame((0, 0, 0.1248)), M['steel'], 'main',
         sharp=40)
    part('plate', bm_cyl(0.0255, 0.0016, 24), frame((0, 0, 0.1270)), M['steel'], 'main', sharp=40)
    bprof = [(0.0, 0.1290), (0.0058, 0.1295), (0.0105, 0.1305), (0.0170, 0.1323), (0.0196, 0.1332),
             (0.0201, 0.1340), (0.0201, 0.1356), (0.0189, 0.1363), (0.0090, 0.1365), (0.0085, 0.1372),
             (0.0050, 0.1377), (0.0, 0.1378)]
    bm, _ = bm_lathe(bprof, 24)
    part('burner', bm, I, M['steel'], 'main', sharp=40)
    # three folding serrated pot supports with pivot rivets
    for k, adeg in enumerate((60, 180, 300)):
        a = adeg * D2R
        rr = Vector((math.cos(a), math.sin(a), 0))
        tt = Vector((-math.sin(a), math.cos(a), 0))
        F = frame(tt * 0.0008, z=-tt, x=rr)
        part(f'arm{k}', bm_prism(arm_outline(), 0.0016), F, M['steel'], 'main', sharp=50)
        part(f'rivet{k}', bm_cyl(0.0016, 0.0042, 8), frame(rr * 0.0238 + Vector((0, 0, 0.1296)), z=tt),
             M['steel'], 'main', sharp=40)
    # pot, with a few dents
    pprof = [(0.0, POT_Z0), (0.050, POT_Z0), (0.0605, POT_Z0 + 0.0004), (0.0662, POT_Z0 + 0.0013),
             (0.0697, POT_Z0 + 0.0029), (0.0714, POT_Z0 + 0.0052), (0.0720, POT_Z0 + 0.0085),
             (0.0720, 0.1650), (0.0720, 0.1760), (0.0720, 0.1870), (0.0720, 0.1980), (0.0720, 0.2090),
             (0.0720, 0.2200), (0.0722, 0.2258), (0.0733, 0.2268), (0.0744, 0.2280), (0.0745, 0.2293),
             (0.0736, 0.2303), (0.0722, 0.2304), (0.0711, 0.2296), (0.0708, 0.2280), (0.0708, 0.2240),
             (0.0, 0.2240)]
    bm, _ = bm_lathe(pprof, 36)
    dents = [(200 * D2R, 0.178, 0.016, 0.0030), (35 * D2R, 0.201, 0.011, 0.0017), (300 * D2R, 0.152, 0.013, 0.0024)]
    for v in bm.verts:
        r = math.hypot(v.co.x, v.co.y)
        if r < 0.05:
            continue
        a = math.atan2(v.co.y, v.co.x)
        disp = 0.0
        for ad, zd, rad, dep in dents:
            da = (a - ad + math.pi) % (2 * math.pi) - math.pi
            disp += dep * math.exp(-((da * 0.072) ** 2 + (v.co.z - zd) ** 2) / rad ** 2)
        v.co.x -= v.co.x / r * disp
        v.co.y -= v.co.y / r * disp
    part('pot', bm, I, M['pot'], 'main', sharp=45)
    lprof = [(0.0, 0.2280), (0.0695, 0.2280), (0.0704, 0.2300), (0.0712, 0.2305),
             (0.0740, 0.2305), (0.0746, 0.2311), (0.0743, 0.2318), (0.0725, 0.2322), (0.0450, 0.2335),
             (0.0200, 0.2346), (0.0, 0.2349)]
    bm, _ = bm_lathe(lprof, 36)
    part('lid', bm, I, M['pot'], 'main', sharp=45)
    kprof = [(0.0, 0.2343), (0.0068, 0.2343), (0.0070, 0.2350), (0.0050, 0.2358), (0.0050, 0.2378),
             (0.0088, 0.2386), (0.0094, 0.2402), (0.0084, 0.2416), (0.0, 0.2419)]
    bm, _ = bm_lathe(kprof, 14)
    part('knob', bm, I, M['knob'], 'main', sharp=50)
    # bail ears and the folding wire bail, hanging tilted against the pot wall
    for s in (-1, 1):
        part(f'ear{s}', bm_box(0.012, 0.0035, 0.010), frame((0, s * 0.0736, BAIL_ZP)), M['pot'], 'main',
             bevel=0.0010, segs=1)
        part(f'earrivet{s}', bm_cyl(0.0018, 0.0012, 8), frame((0, s * 0.0757, BAIL_ZP - 0.0026), z=(0, s, 0)),
             M['wire'], 'main', sharp=40)
    Rb, phi = 0.0775, 108 * D2R
    arc = [(-Rb * math.sin(t) * math.sin(phi), Rb * math.cos(t), BAIL_ZP + Rb * math.sin(t) * math.cos(phi))
           for t in np.linspace(0, math.pi, 27)]
    bail = [(0, 0.0738, BAIL_ZP)] + arc + [(0, -0.0738, BAIL_ZP)]
    part('bail', bm_tube(bail, 0.0012, 6), I, M['wire'], 'main', sharp=60)
    return []


# ==========================================================================
# 3. jerry-style fuel can
# ==========================================================================
FX, FY, FZ0, FZ1, FRR = 0.165, 0.0825, 0.0044, 0.380, 0.022
PA, PB = 0.128, 0.150                    # X-pressed panel half sizes on the broad faces
PZC = (FZ0 + FZ1) / 2
EW = 0.016                               # half width of the X ribs
RECESS = 0.005


def emboss(x, z, soft=0.02, edge=0.014):
    zz = z - PZC
    L = math.hypot(PA, PB)
    dx = min(abs(x * PB - zz * PA), abs(x * PB + zz * PA)) / L
    return sstep(EW, EW + soft, dx) * sstep(0.0, edge, min(PA - abs(x), PB - abs(zz)))


def emboss_height(g, lc):
    """Crisp version of the X pressing for the baked normal (the geometry carries a soft one)."""
    x, y, z = g.sep(lc)
    zz = g.sub(z, PZC)
    L = math.hypot(PA, PB)
    d1 = g.absf(g.div(g.sub(g.mul(x, PB), g.mul(zz, PA)), L))
    d2 = g.absf(g.div(g.add(g.mul(x, PB), g.mul(zz, PA)), L))
    ridge = g.smooth(EW + 0.002, EW + 0.007, g.mn(d1, d2))
    inside = g.smooth(0.001, 0.006, g.mn(g.sub(PA, g.absf(x)), g.sub(PB, g.absf(zz))))
    face = g.smooth(0.6, 0.85, g.absf(g.sep(g.geo('Normal'))[1]))
    return g.mul(g.mul(g.mul(ridge, inside), face), -1.3)


def fc_samples(a, b, step, edge=(0.0, 0.0035, 0.009, 0.0155)):
    n = max(1, int(round((b - a - 2 * FRR) / step)))
    inner = list(np.linspace(a + FRR, b - FRR, n + 1))
    return sorted([a + e for e in edge] + inner + [b - e for e in reversed(edge)])


def build_fuel():
    red, red_fade = (0.24, 0.016, 0.010), (0.30, 0.075, 0.055)
    M = dict(paint=sh_enamel('fc_paint', red, red_fade, chip=1.35, rust=0.8, grime=1.0, s=1.6, low=0.12,
                             crevice=0.6, scratch=1.8, gloss=0.62, extra_height=emboss_height),
             seam=sh_enamel('fc_seam', red, red_fade, chip=1.5, rust=1.4, grime=0.9, s=1.6, low=0.10,
                            crevice=1.4),
             grip=sh_enamel('fc_grip', red, red_fade, chip=1.9, rust=0.4, grime=1.0, s=2.2, low=0.10,
                            crevice=0.8),
             rubber=sh_rubber('fc_rubber'),
             steel=sh_steel('fc_steel', (0.30, 0.29, 0.27), rust=0.8))
    I = frame()
    xs = fc_samples(-FX, FX, 0.024)
    ys = fc_samples(-FY, FY, 0.040)
    zs = fc_samples(FZ0, FZ1, 0.024)
    bm = grid_box(xs, ys, zs)
    lo, hi = Vector((-FX + FRR, -FY + FRR, FZ0 + FRR)), Vector((FX - FRR, FY - FRR, FZ1 - FRR))
    for v in bm.verts:
        p = v.co
        q = Vector((min(max(p.x, lo.x), hi.x), min(max(p.y, lo.y), hi.y), min(max(p.z, lo.z), hi.z)))
        d = p - q
        if d.length > 1e-9:
            v.co = q + d.normalized() * FRR
        if abs(v.co.y) > FY - 1e-6:
            v.co.y -= math.copysign(RECESS * emboss(v.co.x, v.co.z), v.co.y)
    part('body', bm, I, M['paint'], 'main', sharp=50)
    # weld bead round the perimeter, in the plane of the two pressed halves (y = 0)
    rb = FRR + 0.0012
    path = []
    for cx, cz, a0 in ((FX - FRR, FZ0 + FRR, -90), (FX - FRR, FZ1 - FRR, 0), (-FX + FRR, FZ1 - FRR, 90),
                       (-FX + FRR, FZ0 + FRR, 180)):
        for a in np.linspace(a0, a0 + 90, 7):
            path.append((cx + rb * math.cos(a * D2R), 0.0, cz + rb * math.sin(a * D2R)))
    part('bead', bm_tube(path, 0.0032, 8, closed=True), I, M['seam'], 'main', sharp=60)
    # three carry handles: pressed posts with tubular grip bars between them
    for x in (-0.120, -0.040, 0.040, 0.120):
        part(f'post{x}', bm_box(0.012, 0.022, 0.064), frame((x, 0, FZ1 + 0.026)), M['grip'], 'main',
             bevel=0.0052, segs=3)
    for xc in (-0.080, 0.0, 0.080):
        part(f'bar{xc}', bm_cyl(0.0085, 0.080, 14), frame((xc, 0, 0.428), z=(1, 0, 0)), M['grip'], 'main',
             sharp=40)
    # spout on the top corner with a hinged cam-lever cap
    d = Vector((math.sqrt(0.5), 0, math.sqrt(0.5)))
    xo = Vector((math.sqrt(0.5), 0, -math.sqrt(0.5)))
    base = Vector((FX - FRR, 0, FZ1 - FRR)) + d * 0.006
    Fs = frame(base, z=d, x=xo)
    sprof = [(0.0, -0.010), (0.0275, -0.010), (0.0270, -0.004), (0.0240, 0.003), (0.0205, 0.009),
             (0.0195, 0.013), (0.0195, 0.029), (0.0212, 0.0302), (0.0214, 0.0330), (0.0200, 0.0342),
             (0.0, 0.0342)]
    part('spout', bm_lathe([(r, h) for r, h in sprof], 24)[0], Fs, M['paint'], 'main', sharp=45)
    part('gasket', bm_cyl(0.0211, 0.0016, 24), Fs @ Matrix.Translation((0, 0, 0.0346)), M['rubber'], 'main',
         sharp=40)
    cprof = [(0.0, 0.0352), (0.0232, 0.0352), (0.0237, 0.0360), (0.0237, 0.0410), (0.0227, 0.0424),
             (0.0180, 0.0432), (0.0, 0.0436)]
    part('cap', bm_lathe(cprof, 24)[0], Fs, M['grip'], 'main', sharp=45)
    part('hingebr', bm_box(0.007, 0.010, 0.013), Fs @ Matrix.Translation((0.0218, 0, 0.0305)), M['paint'],
         'main', bevel=0.0012, segs=1)
    part('knuckle', bm_cyl(0.0032, 0.015, 10), Fs @ frame((0.0262, 0, 0.0400), z=(0, 1, 0)), M['steel'],
         'main', sharp=40)
    part('cam', bm_box(0.010, 0.009, 0.004), Fs @ Matrix.Translation((0.004, 0, 0.0450)), M['grip'], 'main',
         bevel=0.0012, segs=1)
    lever = [(0.0262, 0, 0.0400), (0.0240, 0, 0.0462), (0.0140, 0, 0.0470), (-0.0100, 0, 0.0470),
             (-0.0260, 0, 0.0458), (-0.0340, 0, 0.0462), (-0.0400, 0, 0.0500)]
    lever = [Fs @ Vector(p) for p in rounded_path(lever, 0.004, 2)]
    part('lever', bm_tube(lever, 0, flat=(0.011, 0.0028)), I, M['grip'], 'main', sharp=50)
    return [('handle', (0.0, 0.0, 0.428))]


# ==========================================================================
# 4. meat in a cloth game bag
# ==========================================================================
MB_C = Vector((-0.03, 0.0, 0.072))
MB_A, MB_B, MB_Cz = 0.124, 0.096, 0.073
def _lumps():
    rng = random.Random(23)
    out = []
    for i in range(16):                    # cuts of meat pushing the cloth out
        while True:
            d = Vector((rng.uniform(-1, 0.6), rng.uniform(-1, 1), rng.uniform(-0.25, 1)))
            if 0.2 < d.length <= 1.0:
                break
        out.append((tuple(d.normalized()), rng.uniform(0.09, 0.21), rng.uniform(0.26, 0.46)))
    for i in range(9):                     # creases where the cloth is pulled between them
        d = Vector((rng.uniform(-1, 0.5), rng.uniform(-1, 1), rng.uniform(0.0, 1)))
        out.append((tuple(d.normalized()), -rng.uniform(0.04, 0.07), rng.uniform(0.10, 0.17)))
    return out


MB_LUMPS = _lumps()
MB_BLOOD = [((-0.25, 0.75, 0.50), 1.0, 0.30), ((0.20, -0.80, 0.30), 0.9, 0.26), ((-0.80, -0.25, 0.55), 0.8, 0.28)]
MB_NECK = [(-0.005, 0.0, 0.072), (0.022, 0.0, 0.0725), (0.045, 0.0, 0.0720), (0.062, 0.0, 0.0710),
           (0.074, 0.0, 0.0700), (0.082, 0.0, 0.0690), (0.091, -0.0025, 0.0675), (0.101, -0.0100, 0.0640),
           (0.110, -0.0230, 0.0570), (0.116, -0.0410, 0.0450), (0.117, -0.0610, 0.0310),
           (0.112, -0.0790, 0.0195), (0.104, -0.0940, 0.0125), (0.096, -0.1050, 0.0095), (0.090, -0.1110, 0.0085)]
MB_NECK_R = [0.046, 0.040, 0.028, 0.019, 0.0135, 0.0108, 0.0130, 0.0185, 0.0240, 0.0280, 0.0300, 0.0300,
             0.0270, 0.0190, 0.0060]
MB_TIE = 5                                    # index of the tie in MB_NECK


def bag_surface(u):
    """Bag body radius along the unit direction u (fraction of the base ellipsoid)."""
    r = 1.0
    for d, amp, w in MB_LUMPS:
        dv = Vector(d).normalized()
        ang = math.acos(max(-1.0, min(1.0, u.dot(dv))))
        r += amp * math.exp(-(ang / w) ** 2)
    taper = sstep(0.40, 1.0, u.x)
    phi = math.atan2(u.z, u.y)
    r *= 1.0 - 0.50 * taper ** 1.5
    r *= 1.0 + 0.07 * taper * math.sin(9 * phi + 2.0 * u.x)
    r *= 1.0 + 0.045 * mnoise.noise(u * 2.6 + Vector((3.1, 0.2, 1.3))) + 0.015 * mnoise.noise(u * 7.0)
    w1 = 1.0 - abs(mnoise.noise(u * 5.0 + Vector((7.7, 1.1, 0.4))))
    w2 = 1.0 - abs(mnoise.noise(u * 9.0 + Vector((0.3, 5.2, 2.9))))
    r -= (0.030 * w1 ** 8 + 0.014 * w2 ** 8) * sstep(-0.6, 0.0, u.z)      # cloth wrinkles
    return r


def ground_flatten(p, centre, k):
    """Soft contact with the ground: heights below k compress towards 0, the bottom spreads a little."""
    if p.z < k:
        z2 = k * math.exp((p.z - k) / k)
        dxy = Vector((p.x - centre.x, p.y - centre.y, 0))
        if dxy.length > 1e-6:
            p = p + dxy.normalized() * (p.z - z2) * -0.5
        p.z = z2
    return p


def build_meat():
    M = dict(bag=sh_gamebag('mb_cloth'), cord=sh_cord('mb_cord'))
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=2.0)
    bmesh.ops.subdivide_edges(bm, edges=list(bm.edges), cuts=16, use_grid_fill=True)
    for v in bm.verts:
        c = v.co
        u = Vector((math.tan(c.x * math.pi / 4), math.tan(c.y * math.pi / 4), math.tan(c.z * math.pi / 4)))
        u.normalize()
        r = bag_surface(u)
        p = MB_C + Vector((u.x * MB_A * r, u.y * MB_B * r, u.z * MB_Cz * r))
        v.co = ground_flatten(p, MB_C, 0.010)
    zmin = min(v.co.z for v in bm.verts)
    for v in bm.verts:
        v.co.z -= zmin
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bag = part('bag', bm, frame(), M['bag'], 'main', sharp=80, wn=False)
    # where cuts of meat press bloody against the cloth: patches for the shader
    c = MB_C - Vector((0, 0, zmin))
    vals = []
    for v in bag.data.vertices:
        u = (v.co - c).normalized()
        b = 0.0
        for d, amp, w in MB_BLOOD:
            ang = math.acos(max(-1.0, min(1.0, u.dot(Vector(d).normalized()))))
            b += amp * math.exp(-(ang / w) ** 2)
        vals.append(b)
    bag.data.attributes.new('blood', 'FLOAT', 'POINT').data.foreach_set('value', vals)
    # gathered neck and the loose end of the bag flopped over to -Y onto the ground
    P, F = path_frames(MB_NECK)
    n = len(P)

    def prof(i, th):
        r = MB_NECK_R[i]
        fold = 0.02 + 0.16 * sstep(1, MB_TIE, i) if i <= MB_TIE else 0.18 + 0.04 * (i - MB_TIE) / (n - MB_TIE)
        rr = r * (1 + fold * math.sin(7 * th + 0.6 * i) + 0.05 * math.sin(3 * th - i))
        squash = 1.0 if i <= MB_TIE + 1 else 1.0 - 0.45 * sstep(MB_TIE + 1, n - 3, i)
        rr *= 1 + (0.10 * math.sin(4 * th + 1.3 * i) if i > MB_TIE else 0.0)
        a, b = rr * math.cos(th), rr * math.sin(th) * squash
        b = max(b, -(P[i].z - 0.0006))           # never through the ground
        return a, b
    part('neck', sweep(MB_NECK, prof, 28, cap0=None, cap1=('fan', Vector(MB_NECK[-1]) + Vector((-0.004, -0.003, 0)))),
         frame(), M['bag'], 'main', sharp=75, wn=False)
    # cord: two turns round the neck, a knot on top and two loose ends
    T0, (t0, u0, v0) = P[MB_TIE], F[MB_TIE]
    for k, off in enumerate((-0.0029, 0.0029)):
        ring = circle_pts(T0 + t0 * off, t0, 0.0124, 18)
        part(f'cord{k}', bm_tube(ring, 0.0026, 6, closed=True), frame(), M['cord'], 'main', sharp=70)
    knot_c = T0 + u0 * 0.0125 + v0 * 0.0055
    kb = bmesh.new()
    bmesh.ops.create_icosphere(kb, subdivisions=2, radius=1.0)
    for v in kb.verts:
        c = v.co.copy()
        v.co = Vector((c.x * 0.0068, c.y * 0.0058, c.z * 0.0050)) * (1 + 0.18 * mnoise.noise(c * 2.3))
    part('knot', kb, frame(knot_c, z=u0, x=t0), M['cord'], 'main', sharp=80, wn=False)
    for k, (dt, side) in enumerate(((-0.004, 1.0), (0.005, 0.7))):
        tail = [knot_c + t0 * dt * 0.5, knot_c + t0 * dt + v0 * 0.009 * side - u0 * 0.002,
                knot_c + t0 * dt * 1.6 + v0 * 0.020 * side - u0 * 0.016,
                knot_c + t0 * dt * 2.0 + v0 * 0.026 * side - u0 * 0.034]
        last = Vector(tail[-1])
        tail.append(Vector((last.x + dt * 2, last.y + 0.010 * side, 0.0027)))
        tail.append(Vector((last.x + dt * 3, last.y + 0.026 * side, 0.0027)))
        part(f'tail{k}', bm_tube(rounded_path(tail, 0.008, 3), 0.0024, 6), frame(), M['cord'], 'main', sharp=70)
    return [('neck', tuple(T0))]


# ==========================================================================
# 5. cooked joint of game meat
# ==========================================================================
CM_X0, CM_X1 = -0.100, 0.100
CM_SEGS = 48


def cm_ring(t):
    """Crust ring at t (0 = rounded end, 1 = cut face), before ground flattening."""
    e = math.sqrt(max(0.0, 1.0 - ((0.30 - t) / 0.30) ** 2)) if t < 0.30 else 1.0
    W = 0.060 * (0.74 + 0.26 * t) * e * (1 + 0.06 * math.sin(7.0 * t + 0.5))
    H = 0.081 * (0.76 + 0.24 * t) * e * (1 + 0.05 * math.sin(5.0 * t + 2.0))
    x = CM_X0 + (CM_X1 - CM_X0) * t
    yo = 0.010 * math.sin(math.pi * t)
    pts = []
    for j in range(CM_SEGS):
        th = 2 * math.pi * j / CM_SEGS
        ex, ey = K.superellipse(th, 2.3)
        top = sstep(-0.5, 0.3, math.sin(th))
        L = (0.070 * math.sin(3 * th + 1.6 * t + 0.4) + 0.040 * math.sin(5 * th - 2.2 * t + 1.0)) * top
        L -= 0.09 * math.exp(-((th - 1.15 - 0.3 * t) / 0.22) ** 2)          # seam between two muscles
        L += 0.09 * mnoise.noise(Vector((x * 16, math.cos(th) * 1.6, math.sin(th) * 1.6)))
        L += 0.10 * math.exp(-((t - 0.62) / 0.18) ** 2) * math.exp(-((th - 2.3) / 0.6) ** 2)
        L += 0.08 * math.exp(-((t - 0.35) / 0.15) ** 2) * math.exp(-((th - 0.5) / 0.5) ** 2)
        y = W * ex * (1 + L) + yo
        z = H / 2 + H / 2 * ey * (1 + L)
        p = ground_flatten(Vector((x, y, z)), Vector((x, yo, H / 2)), 0.007)
        pts.append(p)
    return pts


def build_cooked():
    M = dict(crust=sh_crust('cm_crust'), cut=sh_cutface('cm_cut'))
    ts = [0.006, 0.02, 0.042, 0.07, 0.105, 0.145, 0.19, 0.24, 0.30] + list(np.linspace(0.335, 1.0, 20))
    rings = [cm_ring(t) for t in ts]
    edge = rings[-1]
    c = sum(edge, Vector()) / len(edge)
    fr = [0.96, 0.91, 0.82, 0.66, 0.46, 0.25]
    cap = [[c + (p - c) * f for p in edge] for f in fr]
    first = rings[0]
    c0 = sum(first, Vector()) / len(first)
    apex = Vector((CM_X0 - 0.0006, c0.y, c0.z))
    bm = bm_loft(rings + cap, cap0=('fan', apex), cap1=('fan', c))
    zmin = min(v.co.z for v in bm.verts)
    for v in bm.verts:
        v.co.z -= zmin
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    ob = part('joint', bm, frame(), M['crust'], 'main', sharp=55, wn=False)
    add_mat(ob, M['cut'], lambda p: p.center.x > CM_X1 - 0.0005 and p.normal.x > 0.95)
    # distance from the edge of the cut face, for the crust rim and the cooked band in the shader
    me = ob.data
    E = [Vector((p.x, p.y, p.z - zmin)) for p in edge]
    segs = [(E[i], E[(i + 1) % len(E)]) for i in range(len(E))]
    vals = []
    for v in me.vertices:
        if v.co.x < CM_X1 - 0.0002:
            vals.append(0.0)
            continue
        best = 1.0
        for a, b in segs:
            ab = b - a
            tt = max(0.0, min(1.0, (v.co - a).dot(ab) / max(ab.length_squared, 1e-12)))
            best = min(best, (v.co - (a + ab * tt)).length)
        vals.append(best)
    at = me.attributes.new('cut', 'FLOAT', 'POINT')
    at.data.foreach_set('value', vals)
    return []


# ==========================================================================
# driver
# ==========================================================================
MODELS = {
    'water': dict(file='water_bottle', build=build_water, size=1024, metal=True, ao_mix=0.3, samples=40,
                  shots=[('front34', (0.42, -0.66, 0.30), (0.0, 0.0, 0.122), 50),
                         ('cap_close', (0.16, -0.24, 0.31), (0.0, 0.0, 0.215), 50),
                         ('base_close', (0.20, -0.26, 0.09), (0.0, 0.0, 0.035), 50),
                         ('back_high', (-0.35, 0.45, 0.55), (0.0, 0.0, 0.12), 50)]),
    'stove': dict(file='camp_stove', build=build_stove, size=1024, metal=True, ao_mix=0.3, samples=40,
                  shots=[('front34', (0.46, -0.66, 0.34), (0.0, 0.0, 0.118), 50),
                         ('head_close', (0.17, -0.21, 0.165), (0.012, 0.0, 0.128), 50),
                         ('side', (0.80, 0.08, 0.16), (0.0, 0.0, 0.12), 50),
                         ('top', (0.22, -0.32, 0.62), (0.0, 0.0, 0.16), 50)]),
    'fuel': dict(file='fuel_can', build=build_fuel, device='CPU', size=1024, metal=True, ao_mix=0.35, samples=16,
                 shots=[('front34', (0.85, -1.15, 0.62), (0.0, 0.0, 0.21), 50),
                        ('top_close', (0.38, -0.42, 0.68), (0.06, 0.0, 0.40), 50),
                        ('side', (1.3, -0.2, 0.30), (0.0, 0.0, 0.21), 50),
                        ('rear34', (-0.95, 0.95, 0.55), (0.0, 0.0, 0.21), 50)]),
    'meat': dict(file='meat_bag', build=build_meat, device='CPU', size=512, normal_size=768, orm_ds=2, quality=72,
                 metal=False, ao_mix=0.45,
                 samples=32,
                 shots=[('front34', (0.48, -0.62, 0.38), (0.0, -0.01, 0.06), 50),
                        ('neck_close', (0.30, -0.30, 0.20), (0.085, -0.04, 0.05), 50),
                        ('top', (0.08, -0.16, 0.85), (0.0, -0.01, 0.05), 45),
                        ('rear34', (-0.55, 0.50, 0.34), (0.0, 0.0, 0.06), 50)]),
    'cooked': dict(file='cooked_meat', build=build_cooked, device='CPU', size=512, normal_size=1024, metal=False, ao_mix=0.4,
                   samples=32,
                   shots=[('front34', (0.36, -0.42, 0.28), (0.0, 0.0, 0.035), 50),
                          ('cut_close', (0.30, -0.10, 0.10), (0.09, 0.0, 0.035), 50),
                          ('side', (0.02, -0.62, 0.16), (0.0, 0.0, 0.035), 50),
                          ('rear34', (-0.40, 0.36, 0.26), (0.0, 0.0, 0.035), 50)]),
}
ORDER = ['water', 'stove', 'fuel', 'meat', 'cooked']


def finish(name, extra):
    m = MODELS[name]
    f = m['file']
    ob = join(PARTS['main'], f + '_src')
    print(f'{f}: source triangles {tri_count(ob)}')
    if not QUICK:
        cycles_setup()
        if m.get('device') == 'CPU':                 # the GPU stalls for many minutes on these node graphs
            bpy.context.scene.cycles.device = 'CPU'
        bake_group(ob, f, m['size'], ss=2, samples=m['samples'], metal=m['metal'], ao_mix=m['ao_mix'],
                   uv_margin=0.006, normal_size=m.get('normal_size'), orm_ds=m.get('orm_ds', 1))
    ob.name = ob.data.name = f + '_body'
    root = empty(f, (0, 0, 0), size=0.1)
    ob.parent = root
    objs = [root, ob]
    for nm, loc in extra:
        objs.append(empty(nm, loc, root, size=0.02))
    zmin = min(v.co.z for v in ob.data.vertices)
    print(f'{f}: body triangles {tri_count(ob)}  lowest z {zmin:.5f}')
    return objs


def build_and_export(name):
    m = MODELS[name]
    f = m['file']
    reset()
    random.seed(7)
    extra = m['build']()
    objs = finish(name, extra)
    if QUICK:
        cam, _ = preview_rig('outdoor')
        render_shots(cam, m['shots'], 'quick_' + f)
        return
    raw = K.EXPORT + f'{f}_raw.glb'
    print('raw GLB bytes', export_glb(objs, raw, quality=m.get('quality', 80)))
    out = K.OUT + f'{f}.glb'
    print('packed GLB bytes', gltfpack(raw, out))
    bpy.ops.wm.save_as_mainfile(filepath=K.BASE + f'{f}.blend', compress=True)


def preview(name):
    m = MODELS[name]
    f = m['file']
    reset()
    path = K.OUT + f'{f}.glb'
    if not import_glb(path):
        reset()
        path = K.EXPORT + f'{f}_raw.glb'
        import_glb(path)
    print('previewing', path, os.path.getsize(path))
    verify_scene(f)
    cam, _ = preview_rig('outdoor')
    render_shots(cam, m['shots'], f)


if __name__ == '__main__':
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    names = [a for a in argv if a in MODELS] or ORDER
    for n in names:
        if '--preview' in argv:
            preview(n)
        else:
            build_and_export(n)
