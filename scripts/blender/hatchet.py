"""
STRANDED: BELOW ZERO -- the camp hatchet, built in Blender from code with the helpers of props.py
(bmesh parts, procedural Cycles materials baked to one atlas per material, glTF export, gltfpack).

A generic short camp hatchet (about 0.38 m): an oval hickory handle with a gentle S-curve, a slim
throat and a flared swell at the butt, hung through the eye of a forged head and fixed with a wooden
wedge and a small steel cross-wedge. The head (about 15 cm poll to bit) is forge-blackened with a
hammered surface, worn to bare steel towards the edge and on the poll, with a bright honed bevel band
along the convex bit. No manufacturer's design is reproduced and nothing carries a logo, brand or
readable text. No external textures, scans or downloads.

Runs headless only (Blender 5.x):

    blender --background --factory-startup --python scripts/blender/hatchet.py
    blender --background --factory-startup --python scripts/blender/hatchet.py -- --quick
    blender --background --factory-startup --python scripts/blender/hatchet.py -- --preview

The build bakes, exports assets-src/props/export/hatchet_raw.glb, compresses it with the repo's
gltfpack to assets-src/props/out/hatchet.glb and copies that to public/assets/models/hatchet.glb.
`--quick` skips baking and renders the procedural materials. `--preview` imports the compressed GLB
into a fresh scene, prints the node contract, bounds (three.js axes) and triangle counts, and renders
EEVEE previews to assets-src/props/preview/hatchet_*.png.

Coordinates (Blender): the hatchet lies flat on the ground (z = 0) with the handle along +X (head at
the +X end), the cutting edge towards -Y and the cheeks facing +-Z. In three.js (glTF) that is: handle
along X, edge towards +Z, cheeks facing +-Y, resting on y = 0.

Exported node contract (hatchet.glb):
  hatchet          root, origin at the world origin
    hatchet_body     handle, wedges and head (materials hatchet_wood, hatchet_steel)
    grip             empty at the centre of the grip zone, on the handle centreline
    edge             empty at the middle of the cutting edge
"""
import os, sys, math, shutil, random
import bpy, bmesh
import numpy as np
from mathutils import Vector

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import props as K  # noqa: E402  (shared helpers; props.py's own __main__ does not run on import)
from props import (G, new_mat, part, frame, bm_box, join, empty, tri_count, cycles_setup,  # noqa: E402
                   bake_group, export_glb, gltfpack, preview_rig, render_shots, verify_scene,
                   import_glb, reset, PARTS, link, D2R)

NAME = 'hatchet'
PUBLIC = K.ROOT + 'public/assets/models/'
QUICK = '--quick' in sys.argv

# --------------------------------------------------------------------------
# dimensions (metres, Blender axes)
# --------------------------------------------------------------------------
ZC = 0.0135                 # handle / head centreline height: the head's cheeks rest on z = 0
XM, YE, KE = 0.152, -0.105, 4.0     # edge: middle x, middle y, convexity (y = YE + KE (x - XM)^2)
XH0, XH1 = 0.1425, 0.185    # head bottom / top along the handle at the eye
YEF = -0.022                # front of the eye block, where the cheeks begin
YP = 0.045                  # poll face
D_EF = YEF - YE             # cheek length at the middle of the bit
H_EDGE, HB_SLOPE, D_BEV = 0.0002, 0.25, 0.006   # edge half-thickness, honed bevel slope, bevel width
H_CHEEK, H_EYE, H_POLL = 0.0112, 0.0135, 0.0121  # half-thicknesses
X_TOP = 0.1885              # handle end (protrudes past the head top)


def y_edge(x):
    return YE + KE * (x - XM) ** 2


def xlo_bit(d):
    u = max(0.0, 1.0 - d / D_EF)
    return XH0 - 0.0325 * u ** 1.8        # beard hangs mostly near the edge


def xhi_bit(d):
    u = max(0.0, 1.0 - d / D_EF)
    return XH1 + 0.0100 * u ** 2.2        # toe rises a little


def h_bit(d):
    if d <= D_BEV:
        return H_EDGE + HB_SLOPE * d
    h1 = H_EDGE + HB_SLOPE * D_BEV
    t = min(1.0, (d - D_BEV) / (D_EF - D_BEV))
    return h1 + (H_CHEEK - h1) * (0.25 * t + 0.75 * t ** 1.6)


def sstep(e0, e1, x):
    t = min(1.0, max(0.0, (x - e0) / (e1 - e0)))
    return t * t * (3 - 2 * t)


def h_block(y):
    """Half-thickness of the eye block and poll (y >= YEF): a slight swell (lugs) around the eye."""
    h = H_CHEEK + (H_EYE - H_CHEEK) * sstep(YEF - 0.004, -0.010, y)
    return h + (H_POLL - H_EYE) * sstep(0.014, 0.040, y)


# --------------------------------------------------------------------------
# head: rings of a rounded section (cheeks +-Z, top/bottom faces at the x extremes)
# --------------------------------------------------------------------------
NCHEEK, NCORN = 15, 4
CROWN = 0.07     # cheeks are slightly crowned across the head


def ring_pts(xl, xh, yfun, hfun0, rc_max=0.0050):
    """One closed section loop. yfun(x) gives y, hfun0(x) the half-thickness at x."""
    xc, ha = (xl + xh) / 2, (xh - xl) / 2

    def hfun(x):
        return hfun0(x) * (1 - CROWN * ((x - xc) / ha) ** 2)
    hmin = min(hfun(xl), hfun(xh))
    rc = min(rc_max, hmin * 0.92)
    pts = []

    def add(x, zs):
        pts.append((x, yfun(x), ZC + zs))
    # top-right corner (x = xh, +z) ... going round: +z cheek from xh to xl, -z cheek back
    for k in range(NCORN + 1):
        f = (k / NCORN) * math.pi / 2
        x = xh - rc + rc * math.cos(f)
        add(x, hfun(xh - rc) - rc + rc * math.sin(f))
    for k in range(1, NCHEEK + 1):
        x = (xh - rc) + ((xl + rc) - (xh - rc)) * k / (NCHEEK + 1)
        add(x, hfun(x))
    for k in range(NCORN + 1):
        f = math.pi / 2 + (k / NCORN) * math.pi / 2
        x = xl + rc + rc * math.cos(f)
        add(x, hfun(xl + rc) - rc + rc * math.sin(f))
    for k in range(NCORN + 1):
        f = math.pi + (k / NCORN) * math.pi / 2
        x = xl + rc + rc * math.cos(f)
        add(x, -(hfun(xl + rc) - rc) + rc * math.sin(f))
    for k in range(1, NCHEEK + 1):
        x = (xl + rc) + ((xh - rc) - (xl + rc)) * k / (NCHEEK + 1)
        add(x, -hfun(x))
    for k in range(NCORN + 1):
        f = 1.5 * math.pi + (k / NCORN) * math.pi / 2
        x = xh - rc + rc * math.cos(f)
        add(x, -(hfun(xh - rc) - rc) + rc * math.sin(f))
    return pts


def build_head_bm():
    rings = []
    # bit: rings at constant distance from the curved edge, flattening into straight sections at the eye
    for d in (0.0, 0.0012, 0.0028, 0.0045, D_BEV, 0.0072, 0.0095, 0.013, 0.018, 0.024, 0.031,
              0.039, 0.048, 0.057, 0.066, 0.075, D_EF):
        beta = sstep(0.028, D_EF, d)
        xl, xh = xlo_bit(d), xhi_bit(d)

        def yfun(x, d=d, beta=beta):
            return (y_edge(x) + d) * (1 - beta) + (YE + d) * beta

        def hfun(x, d=d, beta=beta, yfun=yfun):
            da = yfun(x) - y_edge(x)
            return h_bit(da * (1 - beta) + d * beta)
        rings.append(ring_pts(xl, xh, yfun, hfun))
    # eye block and poll (flat sections); the last two inset to round the poll's edges
    for y, ins in ((-0.017, 0), (-0.011, 0), (-0.005, 0), (0.001, 0), (0.007, 0), (0.013, 0), (0.019, 0),
                   (0.026, 0), (0.033, 0), (0.0385, 0), (0.0412, 0.0002), (0.0431, 0.0007), (0.0443, 0.0015),
                   (YP, 0.0027)):
        h = h_block(y) - ins
        tp = 0.0018 * sstep(0.014, 0.040, y)      # the poll is a little shorter than the eye block
        rings.append(ring_pts(XH0 + tp + ins, XH1 - tp - ins, lambda x, y=y: y, lambda x, h=h: h,
                              rc_max=0.0050 - ins * 0.6))
    bm = bmesh.new()
    V = [[bm.verts.new(p) for p in r] for r in rings]
    n = len(V[0])
    for i in range(len(V) - 1):
        A, B = V[i], V[i + 1]
        for j in range(n):
            k = (j + 1) % n
            bm.faces.new((A[j], A[k], B[k], B[j]))
    bm.faces.new(list(reversed(V[0])))
    bm.faces.new(V[-1])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return bm


# --------------------------------------------------------------------------
# handle: lofted oval sections along X (long axis of the oval in the plane of the head)
# --------------------------------------------------------------------------
#        x        a (Y half)  b (Z half)  y offset
HANDLE = [
    (-0.1903, 0.0136, 0.0090, -0.0056),
    (-0.1897, 0.0172, 0.0114, -0.0056),
    (-0.1885, 0.0192, 0.0124, -0.0056),
    (-0.1865, 0.0200, 0.0128, -0.0056),
    (-0.1835, 0.0201, 0.0128, -0.0055),
    (-0.1795, 0.0195, 0.0124, -0.0052),
    (-0.1745, 0.0182, 0.0116, -0.0046),
    (-0.1685, 0.0164, 0.0106, -0.0038),
    (-0.1615, 0.0149, 0.0099, -0.0031),
    (-0.1535, 0.0140, 0.0094, -0.0021),
    (-0.1440, 0.0136, 0.0093, -0.0009),
    (-0.1300, 0.0135, 0.0092, 0.0002),
    (-0.1150, 0.0136, 0.0092, 0.0008),
    (-0.0950, 0.0137, 0.0094, 0.0013),
    (-0.0750, 0.0135, 0.0092, 0.0017),
    (-0.0550, 0.0131, 0.0089, 0.0019),
    (-0.0350, 0.0127, 0.0087, 0.0020),
    (-0.0150, 0.0124, 0.0084, 0.0020),
    (0.0050, 0.0122, 0.0083, 0.0019),
    (0.0250, 0.0120, 0.0081, 0.0018),
    (0.0450, 0.0116, 0.0079, 0.0016),
    (0.0650, 0.0112, 0.0075, 0.0013),
    (0.0850, 0.0111, 0.0074, 0.0009),
    (0.1000, 0.0114, 0.0075, 0.0006),
    (0.1120, 0.0119, 0.0074, 0.0004),
    (0.1220, 0.0128, 0.0074, 0.0002),
    (0.1300, 0.0140, 0.0072, 0.0000),
    (0.1360, 0.0152, 0.0071, 0.0000),
    (0.1410, 0.0160, 0.0070, 0.0000),
    (0.1480, 0.0163, 0.0070, 0.0000),
    (0.1660, 0.0165, 0.0071, 0.0000),
    (0.1840, 0.0167, 0.0072, 0.0000),
    (X_TOP - 0.0013, 0.0167, 0.0072, 0.0000),
    (X_TOP - 0.0004, 0.0160, 0.0066, 0.0000),
    (X_TOP, 0.0150, 0.0058, 0.0000),
]
HSEG = 24
HN = 2.35       # superellipse exponent: an oval with slightly flattened sides


def handle_yoff(x):
    xs = [r[0] for r in HANDLE]
    return float(np.interp(x, xs, [r[3] for r in HANDLE]))


def build_handle_bm():
    bm = bmesh.new()
    V = []
    for x, a, b, yo in HANDLE:
        ring = []
        for j in range(HSEG):
            ex, ey = K.superellipse(2 * math.pi * j / HSEG, HN)
            ring.append(bm.verts.new((x, yo + a * ex, ZC + b * ey)))
        V.append(ring)
    for i in range(len(V) - 1):
        A, B = V[i], V[i + 1]
        for j in range(HSEG):
            k = (j + 1) % HSEG
            bm.faces.new((A[j], A[k], B[k], B[j]))
    bm.faces.new(list(reversed(V[0])))
    bm.faces.new(V[-1])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return bm


# --------------------------------------------------------------------------
# procedural materials (linear RGB)
# --------------------------------------------------------------------------
def sh_hickory(name, wedge=False):
    """Oiled hickory, grain along X. Growth-ring layers run parallel to the head (planes of constant z,
    with run-out and wobble): tight lines on the front and back edges of the handle, wide flame figure
    on the flat sides. Darker grime and hand polish on the grip, overstrike bruises below the head on the
    bit side, a few dents."""
    g = G(new_mat(name))
    lc = g.attr_vec('lc'); pid = g.attr_fac('pid')
    x, y, z = g.sep(lc)
    nx = g.sep(g.geo('Normal'))[0]
    ao = g.ao(0.02)
    w1 = g.mul(g.sub(g.noise(g.vscale(lc, (2.5, 40, 40)), 1, 3, 0.5), 0.5), 0.0016)
    w2 = g.mul(g.sub(g.noise(g.vscale(lc, (0.9, 9, 9)), 1, 3, 0.5), 0.5), 0.010)
    if wedge:
        d = g.add(g.add(g.mul(x, 1.0), g.mul(z, 0.25)), g.add(w1, w2))     # wedge grain runs along its length (Y)
        d = g.add(g.mul(y, 0.08), d)
    else:
        d = g.add(g.add(g.sub(z, ZC), g.add(g.mul(y, 0.06), g.mul(x, 0.014))), g.add(w1, w2))
    rings = g.frac(g.mul(d, g.add(300.0, g.mul(g.noise(g.vscale(lc, (1.5, 30, 30)), 1, 2, 0.5), 120.0))))
    late = g.mul(g.smooth(0.55, 0.92, rings), g.smooth(1.0, 0.97, rings))
    fibre = g.noise(g.vscale(lc, (6, 700, 700)), 1, 3, 0.55)
    pores = g.smooth(0.62, 0.75, g.noise(g.vscale(lc, (30, 2200, 2200)), 1, 2, 0.5))
    mott = g.noise(g.vscale(lc, (2, 18, 18)), 1, 3, 0.55)
    heart = g.smooth(0.52, 0.66, g.noise(g.vscale(lc, (0.7, 22, 60)), 1, 2, 0.5))
    if wedge:
        base = g.mix(mott, (0.34, 0.24, 0.13), (0.44, 0.32, 0.18))
        latec = (0.20, 0.13, 0.065)
    else:
        base = g.mix(g.add(g.mul(mott, 0.75), g.mul(pid, 0.25)), (0.27, 0.125, 0.040), (0.42, 0.215, 0.075))
        base = g.mix(g.mul(heart, 0.55), base, (0.21, 0.085, 0.028))
        latec = (0.13, 0.050, 0.014)
    col = g.mix(g.mul(late, 0.75), base, latec)
    col = g.mix(g.mul(fibre, 0.18), col, (0.52, 0.28, 0.10))
    col = g.mix(g.mul(pores, g.mul(g.one_minus(late), 0.25)), col, (0.16, 0.07, 0.02))
    # end grain soaks up oil and dirt
    endg = g.smooth(0.75, 0.95, g.absf(nx))
    col = g.mix(g.mul(endg, 0.45), col, (0.11, 0.05, 0.018))
    rough = g.add(0.52, g.mul(fibre, 0.12))
    height = g.add(g.add(g.mul(late, 0.35), g.mul(fibre, 0.25)), g.mul(pores, -0.1))
    if not wedge:
        # grip: grime worked into the grain, polished high spots
        gz = g.mul(g.smooth(-0.182, -0.160, x), g.smooth(-0.035, -0.075, x))
        gn = g.noise(g.vscale(lc, (5, 45, 45)), 1, 4, 0.6)
        grime = g.clamp01(g.mul(gz, g.add(0.35, g.mul(gn, 0.9))))
        col = g.mix(g.mul(grime, 0.75), col, (0.085, 0.040, 0.016))
        col = g.mix(g.mul(g.mul(late, grime), 0.4), col, (0.05, 0.024, 0.01))
        rough = g.lerp(grime, rough, 0.40)
        # general handling grime toward the butt and in the AO under the head
        col = g.mix(g.clamp01(g.mul(g.one_minus(ao), 1.4)), col, (0.06, 0.03, 0.012))
        # overstrike bruising just below the head, on the bit side
        bz = g.mul(g.mul(g.smooth(0.098, 0.118, x), g.smooth(0.143, 0.136, x)), g.smooth(-0.002, -0.009, y))
        bn = g.noise(g.vscale(lc, (40, 300, 300)), 1, 4, 0.6)
        bruise = g.clamp01(g.mul(bz, g.smooth(0.42, 0.62, bn)))
        col = g.mix(g.mul(bruise, 0.7), col, (0.09, 0.045, 0.02))
        rough = g.lerp(bruise, rough, 0.75)
        height = g.add(height, g.mul(bruise, -1.2))
        # dents: a sparse scatter of small oval cells
        vc = g.node('ShaderNodeTexVoronoi', feature='F1')
        g._set(vc.inputs['Vector'], g.vscale(lc, (0.5, 1.2, 1.2)))
        g._set(vc.inputs['Scale'], 70.0)
        cell = g.sep(vc.outputs['Color'])[0]
        dent = g.mul(g.smooth(0.90, 0.93, cell), g.smooth(0.30, 0.12, vc.outputs['Distance']))
        col = g.mix(g.mul(dent, 0.45), col, (0.13, 0.06, 0.022))
        height = g.add(height, g.mul(dent, -1.6))
    return g.finish(col, rough, 0.0, height, 0.0004, ao)


def sh_forged(name):
    """Forge-blackened steel: dark scale with a faint blue/brown cast over hammer facets, worn to bare
    steel on the corners and towards the edge, a struck poll, and a bright honed bevel band with cross
    scratches. Reads the head's `ed` attribute (distance from the cutting edge, metres)."""
    g = G(new_mat(name))
    lc = g.attr_vec('lc')
    x, y, z = g.sep(lc)
    ed = g.attr_fac('ed')
    ao = g.ao(0.02)
    cvx = g.mx(g.edge(0.0012, 7), g.smooth(0.3, 0.8, g.convex(0.0015, 2.5)))
    # hammer facets: shallow dishes (squared cell distance) with ridges between them, two sizes
    warp = g.vscale(g.noise(lc, 40, 2, 0.5, color=True), 0.004)
    hp = g.vmath('ADD', g.vscale(lc, (1, 1, 0.35)), warp)
    vd = g.voronoi(hp, 115, 'F1', 'Distance', 0.9)
    vd2 = g.voronoi(hp, 48, 'F1', 'Distance', 1.0)
    dimple = g.add(g.mul(g.mul(vd, vd), 0.85), g.mul(g.mul(vd2, vd2), 0.6))
    ground = g.smooth(0.030, 0.013, ed)                     # ground/polished zone near the edge
    poll = g.smooth(0.0436, 0.0448, y)
    hammer = g.mul(g.one_minus(ground), g.one_minus(poll))
    scale_n = g.noise(lc, 70, 6, 0.65)
    blot = g.noise(lc, 14, 4, 0.6)
    tint = g.noise(lc, 7, 3, 0.5)
    black = g.mix(scale_n, (0.022, 0.022, 0.024), (0.055, 0.051, 0.047))
    black = g.mix(g.mul(g.smooth(0.55, 0.75, tint), 0.8), black, (0.020, 0.026, 0.042))    # bluish cast
    black = g.mix(g.mul(g.smooth(0.42, 0.25, tint), 0.8), black, (0.052, 0.038, 0.026))    # brownish cast
    black = g.mix(g.mul(g.mul(g.smooth(0.35, 0.1, dimple), hammer), 0.25), black, (0.075, 0.074, 0.076))
    # bare steel
    wn = g.noise(lc, 38, 5, 0.65)
    scr = g.noise(g.vscale(lc, (1500, 30, 1500)), 1, 2, 0.5)           # hone/grind scratches along Y
    scr2 = g.noise(g.vscale(lc, (650, 45, 650)), 1, 2, 0.5)
    bare_col = g.mix(scr2, (0.30, 0.30, 0.31), (0.46, 0.46, 0.47))
    bare_edge = g.smooth(0.025, 0.011, g.add(ed, g.mul(g.sub(wn, 0.5), 0.018)))
    corner = g.mul(g.mul(cvx, g.smooth(0.40, 0.58, wn)), 0.9)
    wear = g.clamp01(g.mx(bare_edge, corner))
    col = g.mix(wear, black, bare_col)
    rough = g.add(0.42, g.add(g.mul(scale_n, 0.16), g.mul(blot, 0.12)))
    rough = g.lerp(wear, rough, g.add(0.28, g.mul(scr2, 0.12)))
    metal = g.lerp(wear, 0.62, 1.0)
    # struck poll: dull grey steel with scuffs, scale left in the low spots, bright rolled rim
    scuff = g.noise(g.vscale(lc, (300, 300, 120)), 1, 4, 0.6)
    pcol = g.mix(scuff, (0.075, 0.075, 0.08), (0.19, 0.19, 0.195))
    pcol = g.mix(g.smooth(0.62, 0.72, g.noise(lc, 160, 3, 0.6)), pcol, (0.03, 0.03, 0.032))
    pcol = g.mix(g.mul(cvx, 0.8), pcol, (0.42, 0.42, 0.43))
    col = g.mix(poll, col, pcol)
    rough = g.lerp(poll, rough, g.add(0.38, g.mul(scuff, 0.2)))
    metal = g.lerp(poll, metal, 0.95)
    # honed bevel band
    hone = g.smooth(0.0065, 0.0058, ed)
    hone_col = g.mix(scr, (0.58, 0.58, 0.59), (0.76, 0.76, 0.77))
    col = g.mix(hone, col, hone_col)
    rough = g.lerp(hone, rough, g.add(0.13, g.mul(scr, 0.08)))
    metal = g.lerp(hone, metal, 1.0)
    # a little rust in the crevice where the handle enters the eye
    rust = g.mul(g.smooth(0.55, 0.2, ao), g.smooth(0.5, 0.7, g.noise(lc, 300, 3, 0.6)))
    rust = g.mul(rust, g.one_minus(hone))
    col = g.mix(g.mul(rust, 0.7), col, (0.09, 0.035, 0.012))
    rough = g.lerp(rust, rough, 0.8)
    metal = g.lerp(rust, metal, 0.2)
    height = g.add(g.mul(dimple, hammer), g.mul(scale_n, g.mul(hammer, 0.10)))
    height = g.add(height, g.mul(scr, g.mul(g.add(hone, bare_edge), 0.05)))
    height = g.add(height, g.mul(scuff, g.mul(poll, 0.15)))
    return g.finish(col, rough, metal, height, 0.0009, ao)


def sh_xwedge(name):
    """Small steel cross-wedge: blackened, its driven top worn bright."""
    g = G(new_mat(name))
    lc = g.attr_vec('lc')
    nx = g.sep(g.geo('Normal'))[0]
    n = g.noise(lc, 300, 4, 0.6)
    top = g.smooth(0.6, 0.9, nx)
    col = g.mix(n, (0.02, 0.021, 0.024), (0.05, 0.048, 0.046))
    col = g.mix(top, col, (0.20, 0.20, 0.21))
    rough = g.lerp(top, g.add(0.5, g.mul(n, 0.2)), 0.35)
    metal = g.lerp(top, 0.55, 1.0)
    return g.finish(col, rough, metal, g.mul(n, 0.3), 0.0002, g.ao(0.01))


# --------------------------------------------------------------------------
# build
# --------------------------------------------------------------------------
def build_hatchet():
    reset()
    random.seed(5)
    M = dict(wood=sh_hickory('hk_hickory'), wedge=sh_hickory('hk_wedge', wedge=True),
             steel=sh_forged('hk_forged'), xwedge=sh_xwedge('hk_xwedge'))
    I = frame()
    part('handle', build_handle_bm(), I, M['wood'], 'wood', sharp=50)
    # wooden wedge driven into a kerf along the eye's long axis, steel cross-wedge across it
    bm = bm_box(0.0040, 0.0300, 0.0030)
    part('wedge', bm, frame((X_TOP - 0.0018, 0.0, ZC)), M['wedge'], 'wood', bevel=0.0005, segs=1, sharp=40)
    bm = bm_box(0.0040, 0.0026, 0.0112)
    part('xwedge', bm, frame((X_TOP - 0.0017, 0.0012, ZC)), M['xwedge'], 'steel', bevel=0.0005, segs=1,
         sharp=40)
    head = part('head', build_head_bm(), I, M['steel'], 'steel', sharp=55)
    # distance from the cutting edge for the steel shader (exact on the honed-band rings)
    me = head.data
    co = np.empty(len(me.vertices) * 3, np.float32)
    me.vertices.foreach_get('co', co)
    co = co.reshape(-1, 3)
    ed = co[:, 1] - (YE + KE * (co[:, 0] - XM) ** 2)
    ed = np.where(co[:, 1] > YEF + 0.002, 0.2, np.maximum(ed, 0.0))
    a = me.attributes.new('ed', 'FLOAT', 'POINT')
    a.data.foreach_set('value', ed.astype(np.float32))
    return M


def finish_hatchet():
    wood = join(PARTS['wood'], 'hk_wood')
    steel = join(PARTS['steel'], 'hk_steel')
    print('triangles: wood', tri_count(wood), 'steel', tri_count(steel))
    if not QUICK:
        cycles_setup()
        bake_group(steel, 'hatchet_steel', 1024, ss=2, samples=48, ao_mix=0.25, uv_margin=0.006)
        bake_group(wood, 'hatchet_wood', 1024, ss=2, samples=48, metal=False, ao_mix=0.45, uv_margin=0.006)
    body = join([wood, steel], 'hatchet_body')
    root = empty('hatchet', (0, 0, 0), size=0.2)
    body.parent = root
    e1 = empty('grip', (-0.12, handle_yoff(-0.12), ZC), root, size=0.02)
    e2 = empty('edge', (XM, YE, ZC), root, size=0.02)
    print('hatchet body triangles:', tri_count(body))
    return [root, body, e1, e2]


SHOTS = [
    ('top', (0.0, -0.03, 0.80), (0.0, -0.03, 0.0), 50),
    ('three4', (0.34, -0.48, 0.36), (0.02, -0.025, 0.01), 50),
    ('head_close', (0.31, -0.24, 0.17), (0.155, -0.045, 0.012), 50),
    ('edge_close', (0.17, -0.27, 0.075), (0.155, -0.09, 0.012), 65),
    ('wedge_top', (0.33, 0.05, 0.10), (0.19, 0.0, 0.014), 65),
    ('poll', (0.24, 0.26, 0.12), (0.16, 0.02, 0.013), 55),
    ('grip', (-0.10, -0.22, 0.13), (-0.11, 0.0, 0.012), 50),
]


def held_shot(cam, prefix):
    """Roughly the first-person view: hatchet held upright in front of the camera, head up, edge away."""
    sc = bpy.context.scene
    root = bpy.data.objects.get('hatchet')
    if root is None:
        return
    root.rotation_mode = 'XYZ'
    root.rotation_euler = (0, -80 * D2R, 0)    # handle up, head on top
    root.location = (0, 0, 0.25)
    sc.view_settings.exposure = -0.1
    render_shots(cam, [('held', (-0.10, 0.36, 0.50), (0.02, -0.03, 0.35), 40),
                       ('held_side', (0.30, -0.30, 0.43), (0.02, -0.04, 0.33), 45)], prefix)
    root.rotation_euler = (0, 0, 0)
    root.location = (0, 0, 0)


def preview():
    reset()
    path = K.OUT + f'{NAME}.glb'
    if not import_glb(path):
        reset()
        path = K.EXPORT + f'{NAME}_raw.glb'
        import_glb(path)
    print('previewing', path, os.path.getsize(path))
    verify_scene(NAME)
    cam, _ = preview_rig('outdoor')
    render_shots(cam, SHOTS, NAME)
    held_shot(cam, NAME)


def build_and_export():
    build_hatchet()
    objs = finish_hatchet()
    if QUICK:
        cam, _ = preview_rig('outdoor')
        render_shots(cam, SHOTS[:4], 'quick_' + NAME)
        return
    raw = K.EXPORT + f'{NAME}_raw.glb'
    print('raw GLB bytes', export_glb(objs, raw))
    out = K.OUT + f'{NAME}.glb'
    print('packed GLB bytes', gltfpack(raw, out))
    os.makedirs(PUBLIC, exist_ok=True)
    shutil.copyfile(out, PUBLIC + f'{NAME}.glb')
    print('copied to', PUBLIC + f'{NAME}.glb')
    bpy.ops.wm.save_as_mainfile(filepath=K.BASE + f'{NAME}.blend', compress=True)


if __name__ == '__main__':
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    if '--preview' in argv:
        preview()
    else:
        build_and_export()
