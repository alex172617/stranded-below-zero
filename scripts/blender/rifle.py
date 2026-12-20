"""
STRANDED: BELOW ZERO -- the station rifle, built in Blender from code with the helpers of props.py
(bmesh parts, procedural Cycles materials baked to one atlas per material, glTF export, gltfpack).

A generic bolt-action hunting rifle of the classic sporter kind (about 1.07 m): a walnut stock with a
raised comb and a cheek piece, a slight cast-off, a pistol grip with a black grip cap, a rounded
fore-end with a dark tapered tip, checkered panels on the grip and the fore-end and a satin oil finish;
a black rubber recoil pad; a round blued receiver with an ejection port, a bright bolt with its handle
bent down on the right and a round knob, a sporter-taper barrel with a recessed crown, hinged bottom
metal with a trigger guard and a curved trigger, two sling swivel studs; two rings on bases carrying a
3-9x40-style scope (one-inch tube, flared objective bell, eyepiece with a power ring, elevation and
windage turrets, dark coated lenses). No manufacturer's design is reproduced and nothing carries a
logo, marking or readable text. No external textures, scans or downloads.

Runs headless only (Blender 5.x):

    blender --background --factory-startup --python scripts/blender/rifle.py
    blender --background --factory-startup --python scripts/blender/rifle.py -- --quick
    blender --background --factory-startup --python scripts/blender/rifle.py -- --preview

The build bakes, exports assets-src/props/export/rifle_raw.glb, compresses it with the repo's gltfpack
to assets-src/props/out/rifle.glb and copies that to public/assets/models/rifle.glb. `--quick` skips
baking and renders the procedural materials. `--preview` imports the compressed GLB into a fresh scene,
prints the node contract, bounds (three.js axes), triangle counts and the cross-sections the hands hold,
and renders EEVEE previews to assets-src/props/preview/rifle_*.png.

Coordinates. The game's contract is in three.js axes: muzzle toward +x, top +y, the bolt handle on the
right = +z, lowest point (the grip cap) at y = 0, bore axis at y = 0.093, z = 0. The glTF exporter maps
Blender (x, y, z) to three.js (x, z, -y), so everything here is placed through T(x, y, z), which takes
three.js coordinates and returns the Blender point (x, -z, y): Blender +Z is up and the rifle's right
side is Blender -Y.

Exported node contract (rifle.glb):
  rifle            root, origin at the world origin
    rifle_body       stock, pad, metal, scope (materials rifle_wood, rifle_steel, rifle_rubber)
    grip             empty on the wrist of the stock where the right hand wraps it  (-0.2, 0.066, 0)
    forend           empty in the fore-end where the left hand cradles it          (0.16, 0.058, 0)
    muzzle           empty at the centre of the muzzle                             (0.57, 0.093, 0)
    scope            empty on the scope's optical axis                             (0, 0.142, 0)
"""
import os, sys, math, shutil, random
import bpy, bmesh
import numpy as np
from mathutils import Vector, Matrix

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import props as K  # noqa: E402  (shared helpers; props.py's own __main__ does not run on import)
from props import (G, new_mat, part, frame, bm_box, bm_cyl, bm_lathe, bm_prism, rounded_path,  # noqa: E402
                   join, empty, tri_count, cycles_setup, bake_group, export_glb, gltfpack, preview_rig,
                   render_shots, verify_scene, import_glb, reset, PARTS, D2R)

NAME = 'rifle'
PUBLIC = K.ROOT + 'public/assets/models/'
QUICK = '--quick' in sys.argv


def T(x, y, z=0.0):
    """three.js (x, y, z) -> Blender point."""
    return Vector((x, -z, y))


def TD(x, y, z=0.0):
    """three.js direction -> Blender direction."""
    return Vector((x, -z, y)).normalized()


# --------------------------------------------------------------------------
# the contract (three.js axes, metres)
# --------------------------------------------------------------------------
BORE_Y = 0.093
SCOPE_Y = 0.142
MUZZLE_X = 0.57
GRIP = (-0.2, 0.066, 0.0)
FOREND = (0.16, 0.058, 0.0)

# receiver, barrel
REC_R, REC_X0, REC_X1 = 0.0165, -0.128, 0.098
PORT_X0, PORT_X1 = -0.072, 0.016           # ejection port on the right side
BOLT_X = -0.108                             # bolt handle root
RING_X = (-0.048, 0.055)                    # scope rings
TUBE_R = 0.0127                             # one-inch scope tube


# --------------------------------------------------------------------------
# smooth profiles
# --------------------------------------------------------------------------
def pchip(pts):
    """Monotone cubic (Fritsch-Carlson) through [(x, y), ...]; constant beyond the ends. Vectorised."""
    xs = np.array([p[0] for p in pts], float)
    ys = np.array([p[1] for p in pts], float)
    h = np.diff(xs)
    d = np.diff(ys) / h
    m = np.zeros_like(ys)
    for k in range(1, len(xs) - 1):
        if d[k - 1] * d[k] > 0:
            w1, w2 = 2 * h[k] + h[k - 1], h[k] + 2 * h[k - 1]
            m[k] = (w1 + w2) / (w1 / d[k - 1] + w2 / d[k])
    m[0], m[-1] = d[0], d[-1]
    if len(xs) > 2:
        m[0] = d[0] if d[0] * m[1] >= 0 else 0.0
        m[-1] = d[-1] if d[-1] * m[-2] >= 0 else 0.0

    def f(x):
        x = np.asarray(x, float)
        xc = np.clip(x, xs[0], xs[-1])
        i = np.clip(np.searchsorted(xs, xc) - 1, 0, len(xs) - 2)
        t = (xc - xs[i]) / h[i]
        t2, t3 = t * t, t * t * t
        return ((2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h[i] * m[i]
                + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h[i] * m[i + 1])
    return f


def sstep(e0, e1, x):
    t = np.clip((np.asarray(x, float) - e0) / (e1 - e0), 0.0, 1.0)
    return t * t * (3 - 2 * t)


# --------------------------------------------------------------------------
# stock: a side-profile outline with a thickness field, lofted in sections along x
# --------------------------------------------------------------------------
X_BUTT, X_TIP, R_TIP = -0.484, 0.330, 0.016

TOP = pchip([(-0.484, 0.1130), (-0.45, 0.1152), (-0.40, 0.1163), (-0.34, 0.1160), (-0.30, 0.1142),
             (-0.282, 0.1112), (-0.268, 0.1050), (-0.256, 0.0978), (-0.243, 0.0918), (-0.228, 0.0884),
             (-0.205, 0.0870), (-0.175, 0.0872), (-0.15, 0.0882), (-0.125, 0.0893), (0.10, 0.0895),
             (0.30, 0.0886), (0.33, 0.0880)])
BOTM = pchip([(-0.484, 0.0040), (-0.45, 0.0102), (-0.40, 0.0192), (-0.35, 0.0282), (-0.30, 0.0370),
              (-0.28, 0.0417), (-0.262, 0.0448), (-0.245, 0.0460), (-0.20, 0.0463), (-0.16, 0.0461),
              (-0.135, 0.0452), (-0.12, 0.0449), (0.07, 0.0449), (0.10, 0.0432), (0.16, 0.0392),
              (0.22, 0.0408), (0.27, 0.0458), (0.30, 0.0508), (0.316, 0.0560), (0.326, 0.0630),
              (0.33, 0.0680)])
WID = pchip([(-0.484, 0.0212), (-0.42, 0.0207), (-0.35, 0.0200), (-0.30, 0.0192), (-0.26, 0.0182),
             (-0.23, 0.0177), (-0.20, 0.0180), (-0.17, 0.0186), (-0.14, 0.0200), (-0.11, 0.0214),
             (0.08, 0.0216), (0.16, 0.0219), (0.24, 0.0209), (0.30, 0.0193), (0.33, 0.0182)])
NEXP = pchip([(-0.484, 3.0), (-0.30, 2.9), (-0.245, 2.4), (-0.20, 2.25), (-0.15, 2.6), (-0.12, 3.3),
              (0.07, 3.3), (0.14, 2.7), (0.33, 2.6)])
CTOP = pchip([(-0.484, 0.30), (-0.30, 0.30), (-0.25, 0.12), (-0.20, 0.07), (-0.13, 0.0), (0.10, 0.0),
              (0.33, 0.03)])
CBOT = pchip([(-0.484, 0.12), (-0.30, 0.12), (-0.25, 0.24), (-0.20, 0.16), (-0.13, 0.22), (0.08, 0.22), (0.16, 0.26),
              (0.33, 0.26)])
# pistol grip: rear and front lines x(y), half width b(y); the cap is a straight line tilted so that
# it faces down and a little back (its front corner is the lowest point of the rifle, y = 0)
GREAR = pchip([(0.000, -0.2165), (0.010, -0.2138), (0.020, -0.2111), (0.028, -0.2092), (0.033, -0.2090),
               (0.037, -0.2110), (0.0405, -0.2160), (0.0430, -0.2228), (0.0447, -0.2300), (0.0456, -0.2380),
               (0.0461, -0.2480), (0.0466, -0.2650), (0.060, -0.2900)])
GFRONT = pchip([(0.000, -0.1695), (0.008, -0.1665), (0.016, -0.1615), (0.024, -0.1560), (0.032, -0.1500),
                (0.038, -0.1452), (0.0425, -0.1405), (0.0460, -0.1340), (0.0500, -0.1250), (0.060, -0.1100)])
GB = pchip([(0.0, 0.0156), (0.02, 0.0164), (0.04, 0.0176), (0.06, 0.0182)])
CAP = dict(xr=-0.2165, yr=0.0072, slope=-0.15)    # cap line through (xr, yr); yr is trimmed so min y = 0
CAP_T = 0.0045                               # grip cap thickness (shader)
CAST = 0.003                                 # cast-off at the butt (to the right, +z)
# the sections are cut along lines tilted by k (dx/dy) about y = Y_REF, so the raked grip has no overhang
KSL = pchip([(-0.33, 0.0), (-0.27, 0.35), (-0.13, 0.35), (-0.08, 0.0)])
Y_REF = 0.066


def w_body(x, y):
    yt, yb = TOP(x), BOTM(x)
    v = (y - (yt + yb) / 2) / ((yt - yb) / 2)
    n = NEXP(x)
    av = np.clip(np.abs(v), 0, 1)
    e = (1 - av ** n) ** (1 / n)
    tp = 1 - CTOP(x) * np.maximum(v, 0) ** 2 - CBOT(x) * np.maximum(-v, 0) ** 2
    w = WID(x) * tp * e
    t = np.clip((x - (X_TIP - R_TIP)) / R_TIP, 0, 1)
    w = w * (1 - t ** 2.2) ** (1 / 2.2)
    return np.where(np.abs(v) < 1, w, 0.0)


def y_cap(x):
    return CAP['yr'] + CAP['slope'] * (x - CAP['xr'])


def w_grip(x, y):
    xr, xf = GREAR(y), GFRONT(y)
    a, xc = (xf - xr) / 2, (xf + xr) / 2
    u = np.abs((x - xc) / a)
    e = np.where(u < 1, (1 - np.clip(u, 0, 1) ** 2.4) ** (1 / 2.4), 0.0)
    d = y - y_cap(x)
    rc = 0.0045
    r = np.where(d <= 0, 0.0, np.sqrt(np.clip(1 - (1 - np.clip(d / rc, 0, 1)) ** 2, 0, 1)))
    yb = BOTM(x)
    fade = 1 - sstep(yb + 0.002, yb + 0.012, y)
    inz = (x > -0.29) & (x < -0.10)
    return np.where(inz, GB(y) * e * r * fade, 0.0)


def w_stock(x, y):
    a, b = w_body(x, y), w_grip(x, y)
    return (a ** 6 + b ** 6) ** (1 / 6)


def cast(x):
    return CAST * sstep(-0.25, -0.48, x)


def cheek(x, y):
    """Extra width of the cheek piece on the left side (three.js -z)."""
    win = sstep(-0.462, -0.440, x) * sstep(-0.282, -0.306, x)
    ylo = np.interp(x, [-0.46, -0.40, -0.34, -0.30, -0.28], [0.060, 0.061, 0.066, 0.078, 0.090])
    yt = TOP(x)
    return 0.0036 * win * sstep(ylo, ylo + 0.0035, y) * (1 - sstep(yt - 0.016, yt - 0.006, y))


def stock_rings(us, nlow=6, nup=10):
    """One ring per slice u (the slice is the line x = u + k(u) (y - Y_REF)). Each ring: three.js points,
    the right side bottom->top, then the left side back down. The vertices are spread by arc length in
    two spans, below and above a line 6 mm over the body's bottom, so the rings stay in step where the
    pistol grip grows out of the wrist."""
    rings = []
    for u in us:
        k = float(KSL(u))
        yy = np.linspace(-0.004, 0.125, 2600)
        xx = u + k * (yy - Y_REF)
        idx = np.nonzero(w_stock(xx, yy) > 1e-7)[0]
        yb, yt = yy[max(idx[0] - 1, 0)], yy[min(idx[-1] + 1, len(yy) - 1)]
        ysp = float(BOTM(u)) + 0.006
        for _ in range(3):
            ysp = float(BOTM(u + k * (ysp - Y_REF))) + 0.006
        ysp = min(max(ysp, yb + 0.002), yt - 0.01)
        yk = []
        for y0, y1, nseg, last in ((yb, ysp, nlow, False), (ysp, yt, nup, True)):
            ys = np.linspace(y0, y1, 500)
            ws = w_stock(u + k * (ys - Y_REF), ys)
            if y0 == yb:
                ws[0] = 0.0
            if last:
                ws[-1] = 0.0
            ds = np.sqrt(np.diff(ys) ** 2 * (1 + k * k) + (2.6 * np.diff(ws)) ** 2)
            s = np.concatenate([[0], np.cumsum(ds)])
            st = np.linspace(0, s[-1], nseg + 1)
            yk.extend(np.interp(st, s, ys)[:None if last else -1])
        yk = np.array(yk)
        nhalf = len(yk) - 1
        xk = u + k * (yk - Y_REF)
        wk = w_stock(xk, yk)
        wk[0] = wk[-1] = 0.0
        ck = cheek(xk, yk)
        c = cast(xk)
        right = [(xk[i], yk[i], c[i] + wk[i]) for i in range(nhalf + 1)]
        left = [(xk[i], yk[i], c[i] - wk[i] - ck[i]) for i in range(nhalf - 1, 0, -1)]
        rings.append(right + left)
    return rings


def loft(rings, cap0=None, cap1=None):
    """Quad loft through rings of equal length (three.js points); optional fan caps at both ends."""
    bm = bmesh.new()
    V = [[bm.verts.new(T(*p)) for p in r] for r in rings]
    n = len(V[0])
    for i in range(len(V) - 1):
        A, B = V[i], V[i + 1]
        for j in range(n):
            k = (j + 1) % n
            bm.faces.new((A[j], A[k], B[k], B[j]))
    if cap0 is not None:
        c = bm.verts.new(T(*cap0))
        for j in range(n):
            bm.faces.new((V[0][(j + 1) % n], V[0][j], c))
    if cap1 is not None:
        c = bm.verts.new(T(*cap1))
        for j in range(n):
            bm.faces.new((V[-1][j], V[-1][(j + 1) % n], c))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return bm


def stock_us():
    us = []

    def seg(a, b, step):
        n = max(1, int(round((b - a) / step)))
        us.extend(a + (b - a) * i / n for i in range(n))
    seg(X_BUTT, -0.470, 0.0045)
    seg(-0.470, -0.300, 0.0170)
    seg(-0.300, -0.2050, 0.0045)
    us.extend([-0.2050, -0.2025, -0.2002, -0.1982, -0.1966, -0.1953, -0.1943, -0.1936])
    seg(-0.1929, -0.1500, 0.0055)
    seg(-0.1500, -0.1160, 0.0030)
    seg(-0.1160, 0.2950, 0.0240)
    seg(0.2950, X_TIP - R_TIP, 0.0055)
    for th in np.linspace(0, 82, 7):
        us.append(X_TIP - R_TIP * math.cos(th * D2R))
    return sorted(set(round(x, 6) for x in us))


def compute_stock():
    """Rings of the stock; trims the grip cap so the lowest point of the rifle is exactly y = 0."""
    us = stock_us()
    rings = stock_rings(us)
    for _ in range(3):
        ymin = min(p[1] for r in rings for p in r)
        if abs(ymin) < 2e-5:
            break
        CAP['yr'] -= ymin
        rings = stock_rings(us)
    print('stock rings', len(us), 'verts/ring', len(rings[0]), 'cap yr', round(CAP['yr'], 5),
          'min y', round(min(p[1] for r in rings for p in r), 6))
    return rings


def build_stock(M, rings):
    # the butt end is flat (under the pad); the tip closes on a point just ahead of the last ring
    r0 = np.array(rings[0])
    r1 = np.array(rings[-1])
    cap0 = (X_BUTT, float(r0[:, 1].mean()), float(r0[:, 2].mean()))
    cap1 = (X_TIP + 0.0004, float(r1[:, 1].mean()), float(r1[:, 2].mean()))
    bm = loft(rings, cap0, cap1)
    # UV seams: along the bottom and top centre lines and round three rings, so the stock unwraps into
    # six panels of similar size that pack well into a square atlas
    n, nr = len(rings[0]), len(rings)
    nhalf = n // 2
    xs0 = [float(np.mean([p[0] for p in r])) for r in rings]
    cuts = {0, nr - 1, int(np.argmin([abs(x + 0.25) for x in xs0])), int(np.argmin([abs(x - 0.05) for x in xs0]))}
    bm.verts.ensure_lookup_table()
    for e in bm.edges:
        a, b = e.verts[0].index, e.verts[1].index
        if a >= nr * n or b >= nr * n:
            continue
        (i1, j1), (i2, j2) = divmod(a, n), divmod(b, n)
        if (j1 == j2 and j1 in (0, nhalf)) or (i1 == i2 and i1 in cuts):
            e.seam = True
    part('stock', bm, Matrix(), M['wood'], 'wood', sharp=80, wn=False)
    return rings[0]


def unwrap_seams(ob, margin=0.004):
    """Unwrap along the marked seams (conformal), equalise texel density and pack."""
    K.select_only(ob)
    with bpy.context.temp_override(active_object=ob, object=ob, selected_objects=[ob],
                                   selected_editable_objects=[ob]):
        bpy.ops.object.mode_set(mode='EDIT')
        bpy.ops.mesh.select_all(action='SELECT')
        bpy.ops.uv.unwrap(method='CONFORMAL', margin=margin)
        bpy.ops.uv.average_islands_scale()
        try:
            bpy.ops.uv.pack_islands(margin=margin, rotate=True, shape_method='CONCAVE')
        except TypeError:
            bpy.ops.uv.pack_islands(margin=margin, rotate=True)
        bpy.ops.object.mode_set(mode='OBJECT')


def build_pad(M, butt_ring):
    """Black rubber recoil pad continuing the butt outline, edges rounded, face slightly crowned."""
    P = np.array(butt_ring)[:, 1:]          # (y, z) outline
    n = len(P)
    cy, cz = P[:, 0].mean(), P[:, 1].mean()
    nrm = np.zeros_like(P)
    for j in range(n):
        t = P[(j + 1) % n] - P[j - 1]
        nn = np.array([t[1], -t[0]])
        nn /= max(np.linalg.norm(nn), 1e-9)
        if np.dot(nn, P[j] - [cy, cz]) < 0:
            nn = -nn
        nrm[j] = nn
    ymin, ymax = P[:, 0].min(), P[:, 0].max()
    rings = []
    for x, off, crown in ((X_BUTT + 0.0004, 0.0, 0.0), (-0.4885, 0.0003, 0.0), (-0.4960, 0.0003, 0.0),
                          (-0.5010, 0.0, 0.3), (-0.5032, -0.0010, 0.6), (-0.5046, -0.0026, 0.85),
                          (-0.5052, -0.0048, 1.0)):
        r = []
        for j in range(n):
            y, z = P[j] + nrm[j] * off
            v = (y - (ymin + ymax) / 2) / ((ymax - ymin) / 2)
            r.append((x - crown * 0.0016 * (1 - v * v), y, z))
        rings.append(r)
    bm = loft(rings, None, (-0.5072, cy, cz))
    part('pad', bm, Matrix(), M['rubber'], 'rubber', sharp=70, wn=False)


# --------------------------------------------------------------------------
# metal
# --------------------------------------------------------------------------
def bm_tube_ell(path, a, b, segs=12, caps=True, scale=None):
    """Elliptical tube along a polyline (parallel transport): `a` across the binormal, `b` the normal."""
    Pp = [Vector(p) for p in path]
    n = len(Pp)
    Ts = []
    for i in range(n):
        if i == 0:
            t = Pp[1] - Pp[0]
        elif i == n - 1:
            t = Pp[-1] - Pp[-2]
        else:
            t = (Pp[i + 1] - Pp[i]).normalized() + (Pp[i] - Pp[i - 1]).normalized()
        Ts.append(t.normalized())
    up = Vector((0, 0, 1)) if abs(Ts[0].z) < 0.9 else Vector((1, 0, 0))
    N = (up - Ts[0] * up.dot(Ts[0])).normalized()
    bm = bmesh.new()
    rings = []
    for i in range(n):
        if i > 0:
            ax = Ts[i - 1].cross(Ts[i])
            if ax.length > 1e-9:
                N = Matrix.Rotation(Ts[i - 1].angle(Ts[i]), 3, ax.normalized()) @ N
            N = (N - Ts[i] * N.dot(Ts[i])).normalized()
        B = Ts[i].cross(N)
        s = 1.0 if scale is None else scale[i]
        ring = []
        for j in range(segs):
            th = 2 * math.pi * j / segs
            ring.append(bm.verts.new(Pp[i] + (B * math.cos(th) * a + N * math.sin(th) * b) * s))
        rings.append(ring)
    for i in range(n - 1):
        A, Bv = rings[i], rings[i + 1]
        for j in range(segs):
            k = (j + 1) % segs
            bm.faces.new((A[j], A[k], Bv[k], Bv[j]))
    if caps:
        bm.faces.new(list(reversed(rings[0])))
        bm.faces.new(rings[-1])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return bm


def spline(pts, n):
    """Centripetal-ish Catmull-Rom through the points, n samples."""
    P = [Vector(p) for p in pts]
    P = [P[0] * 2 - P[1]] + P + [P[-1] * 2 - P[-2]]
    out = []
    for i in range(n):
        t = i / (n - 1) * (len(P) - 3)
        k = min(int(t), len(P) - 4)
        f = t - k
        p0, p1, p2, p3 = P[k], P[k + 1], P[k + 2], P[k + 3]
        out.append(0.5 * ((2 * p1) + (-p0 + p2) * f + (2 * p0 - 5 * p1 + 4 * p2 - p3) * f * f
                          + (-p0 + 3 * p1 - 3 * p2 + p3) * f * f * f))
    return out


def knurl(bm, rmin, z0, z1, segs, depth=0.93):
    """Push alternate columns of a lathe in between z0 and z1 (radius above rmin): a ribbed knob."""
    for v in bm.verts:
        rr = math.hypot(v.co.x, v.co.y)
        if rr > rmin and z0 < v.co.z < z1:
            a = math.atan2(v.co.y, v.co.x)
            k = int(round((a + math.pi) / (2 * math.pi) * segs))
            if k % 2:
                v.co.x *= depth
                v.co.y *= depth


def ALONG_X(x, y=BORE_Y, z=0.0):
    """Frame whose local Z runs along the rifle (+x); local X is up, local Y is the right side."""
    return frame(T(x, y, z), z=(1, 0, 0), x=(0, 0, 1))


def build_receiver(M):
    prof = [(0, REC_X0), (0.0150, REC_X0), (0.0160, REC_X0 + 0.0008), (REC_R, REC_X0 + 0.0025),
            (REC_R, -0.100), (REC_R, PORT_X0), (REC_R, -0.040), (REC_R, -0.010), (REC_R, PORT_X1),
            (REC_R, 0.050), (REC_R, REC_X1 - 0.0025), (0.0160, REC_X1 - 0.0008), (0.0150, REC_X1),
            (0, REC_X1)]
    bm, _ = bm_lathe(prof, 28)
    # ejection port: open the right side (local +Y) between PORT_X0 and PORT_X1, give it a wall
    cut = []
    for f in bm.faces:
        c = f.calc_center_median()
        rr = math.hypot(c.x, c.y)
        ang = math.degrees(math.atan2(c.y, c.x))      # from the top (local +X) toward the right (+Y)
        if PORT_X0 < c.z < PORT_X1 and rr > 0.01 and 18 < ang < 100:
            cut.append(f)
    bmesh.ops.delete(bm, geom=cut, context='FACES')
    edges = [e for e in bm.edges if len(e.link_faces) == 1]
    ext = bmesh.ops.extrude_edge_only(bm, edges=edges)
    for v in ext['geom']:
        if isinstance(v, bmesh.types.BMVert):
            rr = math.hypot(v.co.x, v.co.y)
            f = (rr - 0.0028) / rr
            v.co.x *= f
            v.co.y *= f
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    part('receiver', bm, ALONG_X(0), M['blued'], 'steel', sharp=50)
    # dark liner inside the port (faces turned inward), so the port never shows daylight
    bm = bm_cyl(0.0137, PORT_X1 - PORT_X0 + 0.004, 16)
    bmesh.ops.reverse_faces(bm, faces=bm.faces)
    part('portliner', bm, ALONG_X((PORT_X0 + PORT_X1) / 2), M['dark'], 'steel', smooth=False)
    # recoil-lug ring between receiver and barrel
    bm, _ = bm_lathe([(0, 0), (0.0168, 0), (0.0168, 0.0035), (0, 0.0035)], 24)
    part('lugring', bm, ALONG_X(REC_X1 - 0.0005), M['blued'], 'steel', sharp=50)
    # rear tang on top of the wrist
    part('tang', bm_box(0.040, 0.0135, 0.0050), frame(T(-0.146, 0.0868, 0)), M['blued'], 'steel',
         bevel=0.0018, segs=2, angle=40)
    # safety lever beside the tang on the right
    part('safety', bm_box(0.012, 0.0030, 0.0045), frame(T(-0.140, 0.0895, 0.0088), (0, 0, -8)),
         M['blued'], 'steel', bevel=0.0010, segs=1)
    # bolt body (seen through the port), shroud and cocking piece behind the receiver
    part('boltbody', bm_cyl(0.0098, 0.190, 20), ALONG_X(-0.030), M['bright'], 'steel', sharp=50)
    sprof = [(0, -0.0005), (0.0128, -0.0005), (0.0126, 0.008), (0.0120, 0.016), (0.0108, 0.026),
             (0.0098, 0.031), (0.0086, 0.0345), (0.0060, 0.0365), (0, 0.0372)]
    bm, _ = bm_lathe(sprof, 20)
    part('shroud', bm, frame(T(REC_X0, BORE_Y, 0), z=(-1, 0, 0), x=(0, 0, 1)), M['blued'], 'steel',
         sharp=45)
    part('cocker', bm_box(0.014, 0.0070, 0.0070), frame(T(-0.160, BORE_Y - 0.0095, 0)), M['blued'],
         'steel', bevel=0.0018, segs=1)
    # bolt handle: out of the right side, bending down and back, round knob
    pts = [T(BOLT_X, BORE_Y, 0.006), T(BOLT_X, BORE_Y, 0.017), T(BOLT_X - 0.0015, BORE_Y - 0.0015, 0.024),
           T(BOLT_X - 0.0050, BORE_Y - 0.0060, 0.0335), T(BOLT_X - 0.0095, BORE_Y - 0.0140, 0.0425),
           T(BOLT_X - 0.0130, BORE_Y - 0.0205, 0.0485)]
    path = rounded_path(pts, 0.008, 3)
    nseg = len(path)
    sc = [1.0 - 0.28 * i / (nseg - 1) for i in range(nseg)]
    part('boltroot', bm_cyl(0.0112, 0.012, 20), ALONG_X(BOLT_X), M['bright'], 'steel', sharp=50)
    part('handle', bm_tube_ell(path, 0.0050, 0.0044, 10, scale=sc), Matrix(), M['bright'], 'steel', sharp=70,
         wn=False)
    d = (path[-1] - path[-2]).normalized()
    kc = path[-1] + d * 0.0072
    kprof = [(0, -0.0100), (0.0042, -0.0094), (0.0058, -0.0082), (0.0080, -0.0052), (0.0092, -0.0020),
             (0.0095, 0.0008), (0.0091, 0.0036), (0.0080, 0.0062), (0.0060, 0.0084), (0.0034, 0.0098),
             (0, 0.0102)]
    bm, _ = bm_lathe(kprof, 16)
    part('knob', bm, frame(kc, z=d), M['bright'], 'steel', sharp=70, wn=False)
    return kc


def build_barrel(M):
    x0 = REC_X1 + 0.003
    L = MUZZLE_X - x0
    prof = [(0, 0), (0.0158, 0), (0.0158, 0.016), (0.0151, 0.024), (0.0140, 0.045), (0.0128, 0.085),
            (0.0118, 0.140), (0.0108, 0.210), (0.0099, 0.290), (0.0093, 0.370), (0.0090, 0.430),
            (0.0089, L - 0.0035), (0.0086, L - 0.0010), (0.0080, L), (0.0062, L - 0.0006),
            (0.0045, L - 0.0016), (0.0036, L - 0.0024), (0.0035, L - 0.020), (0, L - 0.020)]
    bm, _ = bm_lathe(prof, 24)
    part('barrel', bm, ALONG_X(x0), M['blued'], 'steel', sharp=50)
    # the bore, dark inside the crown
    part('bore', bm_cyl(0.00352, 0.018, 12), ALONG_X(MUZZLE_X - 0.0115), M['dark'], 'steel', smooth=False)


def build_bottom_metal(M):
    # strap under the action (top hidden in the stock), hinged floorplate, guard bow, trigger
    part('strap', bm_box(0.212, 0.0150, 0.0046), frame(T(-0.035, 0.0458, 0)), M['blued'], 'steel',
         bevel=0.0016, segs=2)
    outl = []
    for cx, cy, a0, r in ((0.064 - 0.010, 0.0172 - 0.010, 0, 0.010), (-0.058 + 0.005, 0.0172 - 0.005, 90, 0.005),
                          (-0.058 + 0.005, -0.0172 + 0.005, 180, 0.005), (0.064 - 0.010, -0.0172 + 0.010, 270, 0.010)):
        for a in np.linspace(a0, a0 + 90, 5):
            outl.append((cx + r * math.cos(a * D2R), cy + r * math.sin(a * D2R)))
    part('floorplate', bm_prism(outl, 0.0046), frame(T(0, 0.0434, 0)), M['blued'], 'steel',
         bevel=0.0014, segs=2, angle=40)
    part('hinge', bm_cyl(0.0021, 0.022, 10), frame(T(0.0618, 0.0456, 0), z=(0, 1, 0)), M['blued'], 'steel',
         sharp=50)
    guard = spline([T(-0.1395, 0.0462), T(-0.1412, 0.0360), T(-0.1372, 0.0255), T(-0.1250, 0.0185),
                    T(-0.1060, 0.0166), T(-0.0870, 0.0182), T(-0.0730, 0.0245), T(-0.0640, 0.0345),
                    T(-0.0598, 0.0455)], 20)
    part('guard', bm_tube_ell(guard, 0.0054, 0.0020, 10), Matrix(), M['blued'], 'steel', sharp=60, wn=False)
    part('latch', bm_box(0.0045, 0.0060, 0.0070), frame(T(-0.0650, 0.0418, 0), (0, -20, 0)), M['blued'],
         'steel', bevel=0.0012, segs=1)
    path = spline([T(-0.0985, 0.0470), T(-0.0998, 0.0390), T(-0.1022, 0.0320), T(-0.1030, 0.0265),
                   T(-0.1012, 0.0228), T(-0.0990, 0.0215)], 12)
    sc = [1.0 - 0.22 * i / (len(path) - 1) for i in range(len(path))]
    part('trigger', bm_tube_ell(path, 0.0034, 0.0026, 10, scale=sc), Matrix(), M['blued'], 'steel', sharp=70,
         wn=False)
    # action screws
    for x, y in ((-0.1345, 0.0435), (0.0570, 0.0434)):
        bm, _ = bm_lathe([(0, 0), (0.0036, 0), (0.0034, 0.0008), (0.0022, 0.0013), (0, 0.0014)], 12)
        part(f'ascrew{x}', bm, frame(T(x, y, 0), z=(0, 0, -1)), M['blued'], 'steel', sharp=50)


def build_studs(M):
    for nm, x in (('rear', -0.400), ('front', 0.270)):
        yb = float(BOTM(x))
        dydx = float((BOTM(x + 0.002) - BOTM(x - 0.002)) / 0.004)
        ax = TD(dydx, -1.0, 0.0)
        base = T(x, yb + 0.0006, 0.0)
        part(f'{nm}_esc', bm_cyl(0.0058, 0.0014, 12, center=False), frame(base, z=ax), M['blued'], 'steel',
             sharp=40)
        prof = [(0, 0), (0.0040, 0), (0.0040, 0.0085), (0.0034, 0.0104), (0.0018, 0.0113), (0, 0.0115)]
        bm, _ = bm_lathe(prof, 10)
        part(f'{nm}_stud', bm, frame(base, z=ax), M['bright'], 'steel', sharp=45)
        part(f'{nm}_hole', bm_cyl(0.0017, 0.0086, 10), frame(base + ax * 0.0068, z=(0, 1, 0)), M['dark'],
             'steel', smooth=False)


def build_scope(M):
    sy = SCOPE_Y
    prof = [(0.0150, -0.1610), (0.0157, -0.1650), (0.0181, -0.1652), (0.0190, -0.1638), (0.0193, -0.1600),
            (0.0193, -0.1340), (0.0189, -0.1300), (0.0172, -0.1272), (0.0170, -0.1240)]
    # power ring with ribs
    z = -0.1240
    for i in range(4):
        prof += [(0.0177, z + 0.0008), (0.0177, z + 0.0034), (0.0171, z + 0.0041)]
        z += 0.0045
    prof += [(0.0170, -0.1025), (0.0166, -0.0990), (0.0136, -0.0945), (TUBE_R, -0.0915),
             (TUBE_R, 0.0850), (0.0133, 0.0915),
             (0.0158, 0.1030), (0.0196, 0.1150), (0.0224, 0.1240), (0.0235, 0.1310), (0.0237, 0.1360),
             (0.0237, 0.1640), (0.0233, 0.1682), (0.0222, 0.1696), (0.0211, 0.1696), (0.0208, 0.1668)]
    bm, _ = bm_lathe(prof, 26)
    part('scope', bm, ALONG_X(0, sy), M['anod'], 'steel', sharp=40)
    # turret saddle
    sprof = [(TUBE_R - 0.0004, -0.0255), (0.0148, -0.0245), (0.0157, -0.0222), (0.0159, -0.0150),
             (0.0159, 0.0150), (0.0157, 0.0222), (0.0148, 0.0245), (TUBE_R - 0.0004, 0.0255)]
    bm, _ = bm_lathe(sprof, 24, n=3.2)
    part('saddle', bm, ALONG_X(0, sy), M['anod'], 'steel', sharp=40)
    # elevation (top) and windage (right) turrets: base, ribbed cap
    tprof = [(0, 0), (0.0099, 0), (0.0099, 0.0108), (0.0094, 0.0114), (0.0106, 0.0118), (0.0107, 0.0124),
             (0.0107, 0.0198), (0.0102, 0.0207), (0.0088, 0.0211), (0.0083, 0.0206), (0, 0.0206)]
    for nm, F in (('elev', frame(T(0, sy + 0.0100, 0), z=(0, 0, 1))),
                  ('wind', frame(T(0, sy, 0.0100), z=TD(0, 0, 1)))):
        bm, _ = bm_lathe(tprof, 20)
        knurl(bm, 0.0103, 0.0126, 0.0196, 20, 0.95)
        part(nm, bm, F, M['anod'], 'steel', sharp=40)
    # lenses: dark coated glass front and rear
    part('lens_front', bm_cyl(0.0210, 0.0012, 32), ALONG_X(0.1664, sy), M['lens'], 'steel', sharp=40)
    part('lens_rear', bm_cyl(0.0153, 0.0012, 24), ALONG_X(-0.1618, sy), M['lens'], 'steel', sharp=40)


def build_mounts(M):
    sy = SCOPE_Y
    rtop = REC_R + BORE_Y
    for i, x in enumerate(RING_X):
        # base on the receiver (bottom sunk into the round top), ring stem, ring, ears with screws
        part(f'base{i}', bm_box(0.026, 0.0160, 0.0090), frame(T(x, rtop + 0.0010, 0)), M['blued'], 'steel',
             bevel=0.0015, segs=1)
        for dx in (-0.0075, 0.0075):
            bm, _ = bm_lathe([(0, 0), (0.0024, 0), (0.0022, 0.0006), (0.0012, 0.0010), (0, 0.0011)], 8)
            part(f'bscrew{i}{dx}', bm, frame(T(x + dx, rtop + 0.0055, 0), z=(0, 0, 1)), M['blued'], 'steel',
                 sharp=50)
        part(f'stem{i}', bm_box(0.0125, 0.0130, 0.0140), frame(T(x, sy - 0.0185, 0)), M['blued'], 'steel',
             bevel=0.0015, segs=1)
        rprof = [(TUBE_R + 0.0002, -0.0064), (0.0150, -0.0064), (0.0159, -0.0058), (0.0160, -0.0040),
                 (0.0160, 0.0040), (0.0159, 0.0058), (0.0150, 0.0064), (TUBE_R + 0.0002, 0.0064),
                 (TUBE_R + 0.0002, -0.0064)]
        bm, _ = bm_lathe(rprof, 20)
        part(f'ring{i}', bm, ALONG_X(x, sy), M['blued'], 'steel', sharp=40)
        for s in (-1, 1):
            part(f'ear{i}{s}', bm_box(0.0118, 0.0070, 0.0072), frame(T(x, sy, s * 0.0168)), M['blued'], 'steel',
                 bevel=0.0014, segs=1)
            bm, _ = bm_lathe([(0, 0), (0.0021, 0), (0.0021, 0.0012), (0.0016, 0.0017), (0, 0.0017)], 8)
            part(f'rscrew{i}{s}', bm, frame(T(x, sy + 0.0020, s * 0.0203), z=TD(0, 0, s)), M['blued'], 'steel',
                 sharp=50)
        # cross-bolt nut on the left of the base
        bm, _ = bm_lathe([(0, 0), (0.0038, 0), (0.0038, 0.0025), (0.0031, 0.0032), (0, 0.0032)], 6,
                         a0=math.pi / 6)
        part(f'xnut{i}', bm, frame(T(x, rtop + 0.0010, -0.0080), z=TD(0, 0, -1)), M['blued'], 'steel', sharp=40)


# --------------------------------------------------------------------------
# procedural materials (linear RGB)
# --------------------------------------------------------------------------
def rr_metric(g, a, b, ha, hb, p=6.0):
    t1 = g.pow(g.div(g.absf(a), ha), p)
    t2 = g.pow(g.div(g.absf(b), hb), p)
    return g.pow(g.add(t1, t2), 1.0 / p)


def sh_walnut(name):
    """Oiled walnut with a satin finish. Grain along X with wavy dark figure, open pores, checkered
    panels on the grip and the fore-end (diamonds with a border), a black grip cap and a dark tapered
    fore-end tip. lc is model space (Blender): x along, y lateral (right = -y), z up."""
    g = G(new_mat(name))
    lc = g.attr_vec('lc')
    x, y, z = g.sep(lc)
    ao = g.ao(0.025)
    ay = g.absf(y)
    w1 = g.mul(g.sub(g.noise(g.vscale(lc, (3, 28, 28)), 1, 3, 0.5), 0.5), 0.004)
    w2 = g.mul(g.sub(g.noise(g.vscale(lc, (0.8, 6, 6)), 1, 2, 0.5), 0.5), 0.016)
    layer = g.add(g.add(z, g.mul(y, 0.45)), g.add(w1, w2))
    layer = g.add(layer, g.mul(x, -0.035))
    rings = g.frac(g.mul(layer, g.add(160.0, g.mul(g.noise(g.vscale(lc, (1.2, 20, 20)), 1, 2, 0.5), 80.0))))
    late = g.mul(g.smooth(0.55, 0.9, rings), g.smooth(1.0, 0.95, rings))
    fig = g.noise(g.vscale(lc, (2.2, 26, 18)), 1, 4, 0.62, dist=1.4)
    streak = g.smooth(0.47, 0.66, fig)
    mott = g.noise(g.vscale(lc, (1.5, 9, 9)), 1, 3, 0.55)
    fibre = g.noise(g.vscale(lc, (10, 800, 800)), 1, 3, 0.55)
    pores = g.smooth(0.64, 0.76, g.noise(g.vscale(lc, (22, 650, 650)), 1, 2, 0.5))
    base = g.mix(mott, (0.072, 0.033, 0.014), (0.135, 0.066, 0.028))
    base = g.mix(g.mul(g.smooth(0.35, 0.75, g.noise(g.vscale(lc, (1.0, 14, 10)), 1, 3, 0.6, dist=0.8)), 0.6),
                 base, (0.155, 0.085, 0.040))
    col = g.mix(g.mul(late, 0.42), base, (0.048, 0.021, 0.008))
    col = g.mix(g.mul(streak, 0.88), col, (0.022, 0.0095, 0.004))
    col = g.mix(g.mul(fibre, 0.12), col, (0.22, 0.12, 0.055))
    col = g.mix(g.mul(pores, 0.45), col, (0.024, 0.010, 0.004))
    rough = g.add(0.36, g.add(g.mul(fibre, 0.08), g.mul(pores, 0.10)))
    height = g.add(g.mul(late, 0.12), g.add(g.mul(fibre, 0.10), g.mul(pores, -0.25)))
    # checkering: two families of lines over (s1, s2), diamonds elongated along the rifle
    s1 = g.add(x, ay)
    s2 = g.sub(z, g.mul(ay, 0.7))
    ca, sa = math.cos(26 * D2R), math.sin(26 * D2R)
    pitch = 0.0016
    p1 = g.div(g.sub(g.mul(s2, ca), g.mul(s1, sa)), pitch)
    p2 = g.div(g.add(g.mul(s2, ca), g.mul(s1, sa)), pitch)
    t1 = g.mul(g.absf(g.sub(g.frac(p1), 0.5)), 2.0)
    t2 = g.mul(g.absf(g.sub(g.frac(p2), 0.5)), 2.0)
    pyr = g.mn(t1, t2)
    mg = rr_metric(g, g.sub(g.sub(x, g.mul(g.sub(z, 0.026), 0.30)), -0.17675), g.sub(z, 0.0300), 0.02675, 0.0160)
    mf = rr_metric(g, g.sub(x, 0.1850), g.sub(z, 0.0570), 0.0680, 0.0215, 5.0)
    m = g.mn(mg, g.mul(mf, 1.0))
    panel = g.smooth(1.0, 0.985, m)
    border = g.smooth(0.010, 0.003, g.absf(g.sub(m, 1.022)))
    col = g.mix(panel, col, g.mix(g.smooth(0.0, 0.5, pyr), g.mix(0.5, col, (0.030, 0.013, 0.005)), col))
    col = g.mix(g.mul(border, 0.8), col, (0.035, 0.015, 0.006))
    rough = g.lerp(panel, rough, g.add(0.62, g.mul(g.one_minus(pyr), 0.15)))
    height = g.add(g.mul(height, g.one_minus(panel)), g.mul(panel, g.mul(pyr, 0.9)))
    height = g.add(height, g.mul(border, -0.8))
    # grip cap (below a plane parallel to the cap face) with a thin spacer line, dark fore-end tip
    capd = g.sub(z, g.add(CAP_T + CAP['yr'], g.mul(g.sub(x, CAP['xr']), CAP['slope'])))
    capx = g.mul(g.smooth(-0.140, -0.150, x), g.smooth(-0.245, -0.235, x))
    capm = g.mul(g.smooth(0.0002, -0.0002, capd), capx)
    spacer = g.mul(g.smooth(0.0011, 0.0005, g.absf(g.sub(capd, 0.0006))), capx)
    tipd = g.sub(x, g.add(0.3010, g.mul(g.sub(z, 0.065), -0.35)))
    tipm = g.smooth(-0.0002, 0.0002, tipd)
    tspacer = g.smooth(0.0011, 0.0005, g.absf(g.sub(tipd, -0.0006)))
    blk = g.mix(g.noise(lc, 300, 3, 0.5), (0.010, 0.0095, 0.009), (0.020, 0.018, 0.017))
    rose = g.mix(g.smooth(0.4, 0.7, g.noise(g.vscale(lc, (3, 60, 60)), 1, 3, 0.6)), (0.030, 0.012, 0.006),
                 (0.012, 0.006, 0.004))
    col = g.mix(capm, col, blk)
    col = g.mix(tipm, col, rose)
    col = g.mix(g.clamp01(g.add(spacer, tspacer)), col, (0.012, 0.011, 0.010))
    rough = g.lerp(capm, rough, 0.30)
    rough = g.lerp(tipm, rough, 0.28)
    height = g.add(height, g.mul(g.add(spacer, tspacer), -0.5))
    height = g.lerp(g.add(capm, tipm), height, 0.0)
    # handling: oil darkens the grip and the fore-end belly a little, AO in the inletting
    col = g.mix(g.clamp01(g.mul(g.one_minus(ao), 1.3)), col, (0.025, 0.011, 0.004))
    return g.finish(col, rough, 0.0, height, 0.00045, ao)


def sh_blued(name, wear=1.0):
    """Hot-blued steel: deep blue-black, polished along the bore, faint wear to grey on sharp edges."""
    g = G(new_mat(name))
    lc = g.attr_vec('lc')
    ao = g.ao(0.02)
    pol = g.noise(g.vscale(lc, (2.5, 700, 700)), 1, 3, 0.5)
    mott = g.noise(lc, 45, 4, 0.6)
    edge = g.smooth(0.45, 0.9, g.convex(0.0010, 2.2))
    wearm = g.mul(g.mul(edge, g.smooth(0.45, 0.65, g.noise(lc, 70, 5, 0.6))), 0.55 * wear)
    base = g.mix(mott, (0.026, 0.029, 0.038), (0.040, 0.044, 0.058))
    col = g.mix(wearm, base, (0.24, 0.24, 0.25))
    col = g.mix(g.clamp01(g.mul(g.one_minus(ao), 0.8)), col, (0.012, 0.012, 0.014))
    rough = g.add(0.22, g.add(g.mul(pol, 0.09), g.mul(mott, 0.05)))
    rough = g.lerp(wearm, rough, 0.30)
    metal = g.lerp(wearm, 0.85, 1.0)
    height = g.add(g.mul(pol, 0.12), g.mul(mott, 0.04))
    return g.finish(col, rough, metal, height, 0.0002, ao)


def sh_anod(name):
    """The scope: matte black anodised aluminium, a little satin, hardly any wear."""
    g = G(new_mat(name))
    lc = g.attr_vec('lc')
    ao = g.ao(0.015)
    n = g.noise(lc, 400, 3, 0.5)
    mott = g.noise(lc, 30, 3, 0.55)
    edge = g.mul(g.mx(g.edge(0.0008, 6), g.smooth(0.3, 0.8, g.convex(0.0010, 2.5))), 0.35)
    col = g.mix(mott, (0.012, 0.012, 0.013), (0.020, 0.020, 0.021))
    col = g.mix(edge, col, (0.07, 0.07, 0.072))
    col = g.mix(g.clamp01(g.one_minus(ao)), col, (0.006, 0.006, 0.006))
    rough = g.add(0.40, g.add(g.mul(n, 0.08), g.mul(mott, 0.05)))
    return g.finish(col, rough, 0.30, g.mul(n, 0.08), 0.0002, ao)


def sh_bright(name):
    """Polished bright steel (bolt, studs)."""
    g = G(new_mat(name))
    lc = g.attr_vec('lc')
    ao = g.ao(0.0025)
    pol = g.noise(g.vscale(lc, (3, 900, 900)), 1, 3, 0.5)
    mott = g.noise(lc, 60, 4, 0.6)
    col = g.mix(mott, (0.42, 0.42, 0.43), (0.56, 0.56, 0.57))
    col = g.mix(g.clamp01(g.mul(g.one_minus(ao), 1.2)), col, (0.08, 0.075, 0.07))
    rough = g.add(0.16, g.add(g.mul(pol, 0.10), g.mul(mott, 0.06)))
    return g.finish(col, rough, 1.0, g.mul(pol, 0.1), 0.0002, ao)


def sh_lens(name):
    """Coated objective/ocular glass: nearly black with a violet-green tint, glossy."""
    g = G(new_mat(name))
    lc = g.attr_vec('lc')
    x, y, z = g.sep(lc)
    r = g.math('SQRT', g.add(g.mul(x, x), g.mul(y, y)))
    col = g.mix(g.smooth(0.004, 0.020, r), (0.006, 0.012, 0.012), (0.016, 0.008, 0.022))
    return g.finish(col, 0.04, 0.0, None, 0.0, g.ao(0.01))


def sh_dark(name):
    g = G(new_mat(name))
    g.mat.use_backface_culling = True
    return g.finish((0.004, 0.004, 0.0045), 0.6, 0.3, None, 0.0, g.ao(0.01))


def sh_pad(name):
    """Black rubber recoil pad: fine stipple, slightly lighter scuffs on the edges."""
    g = G(new_mat(name))
    lc = g.attr_vec('lc')
    ao = g.ao(0.01)
    n = g.noise(lc, 900, 3, 0.6)
    m = g.noise(lc, 40, 4, 0.6)
    edge = g.mul(g.edge(0.0015, 6), 0.4)
    col = g.mix(m, (0.011, 0.011, 0.011), (0.018, 0.018, 0.018))
    col = g.mix(edge, col, (0.040, 0.040, 0.040))
    col = g.mix(g.clamp01(g.one_minus(ao)), col, (0.006, 0.006, 0.006))
    rough = g.add(0.72, g.mul(n, 0.15))
    return g.finish(col, rough, 0.0, g.mul(n, 0.35), 0.0003, ao)


# --------------------------------------------------------------------------
# build
# --------------------------------------------------------------------------
def build_rifle():
    reset()
    random.seed(7)
    rings = compute_stock()
    M = dict(wood=sh_walnut('rf_walnut'), rubber=sh_pad('rf_pad'), blued=sh_blued('rf_blued'),
             anod=sh_anod('rf_anod'), bright=sh_bright('rf_bright'), lens=sh_lens('rf_lens'),
             dark=sh_dark('rf_dark'))
    butt = build_stock(M, rings)
    build_pad(M, butt)
    build_receiver(M)
    build_barrel(M)
    build_bottom_metal(M)
    build_studs(M)
    build_scope(M)
    build_mounts(M)
    return M


def finish_rifle():
    big = sorted(((tri_count(o), o.name) for g in PARTS.values() for o in g), reverse=True)[:14]
    print('largest parts:', ', '.join(f'{n} {t}' for t, n in big))
    wood = join(PARTS['wood'], 'rf_wood')
    steel = join(PARTS['steel'], 'rf_steel')
    rubber = join(PARTS['rubber'], 'rf_rubber')
    print('triangles: wood', tri_count(wood), 'steel', tri_count(steel), 'rubber', tri_count(rubber))
    if not QUICK:
        cycles_setup()
        bake_group(steel, 'rifle_steel', 2048, ss=1, samples=64, ao_mix=0.2, uv_margin=0.004)
        unwrap_seams(wood, 0.003)
        bake_group(wood, 'rifle_wood', 2048, ss=2, samples=40, metal=False, ao_mix=0.35, keep_uv=True)
        bake_group(rubber, 'rifle_rubber', 512, ss=2, samples=32, metal=False, ao_mix=0.3, uv_margin=0.01)
    body = join([wood, steel, rubber], 'rifle_body')
    root = empty('rifle', (0, 0, 0), size=0.3)
    body.parent = root
    es = [empty('grip', T(*GRIP), root, size=0.03), empty('forend', T(*FOREND), root, size=0.03),
          empty('muzzle', T(MUZZLE_X, BORE_Y, 0), root, size=0.03), empty('scope', T(0, SCOPE_Y, 0), root, size=0.03)]
    print('rifle body triangles:', tri_count(body))
    return [root, body] + es


SHOTS = [
    ('side_right', (0.035, -1.75, 0.10), (0.035, 0.0, 0.085), 50),
    ('side_left', (0.035, 1.75, 0.10), (0.035, 0.0, 0.085), 50),
    ('three4', (0.75, -0.95, 0.55), (0.02, 0.0, 0.07), 50),
    ('top', (0.035, 0.0, 1.75), (0.035, 0.0, 0.0), 50),
    ('action', (-0.02, -0.40, 0.17), (-0.06, 0.0, 0.08), 50),
    ('grip_left', (-0.16, 0.36, 0.09), (-0.17, 0.0, 0.05), 50),
    ('butt', (-0.80, -0.38, 0.20), (-0.45, 0.0, 0.06), 50),
    ('scope_front', (0.42, -0.22, 0.22), (0.12, 0.0, 0.135), 50),
    ('muzzle', (0.66, -0.07, 0.125), (0.57, 0.0, 0.093), 60),
    ('fpv', (-0.62, 0.20, 0.30), (0.25, -0.02, 0.10), 40),
    ('grip_under', (-0.34, 0.24, 0.012), (-0.20, 0.0, 0.040), 50),
]


def print_sections():
    """Cross-sections of the wood where the hands hold the rifle (three.js axes)."""
    ob = next((o for o in bpy.context.scene.objects if o.type == 'MESH' and o.data.materials and any(m and 'rifle_' in m.name for m in o.data.materials)), None)
    if ob is None:
        return
    dg = bpy.context.evaluated_depsgraph_get()
    ev = ob.evaluated_get(dg)
    me = ev.to_mesh()
    wood_mi = [i for i, m in enumerate(ob.data.materials) if m and 'wood' in m.name]
    co = np.array([tuple(ob.matrix_world @ v.co) for v in me.vertices])
    edges = set()
    for p in me.polygons:
        if p.material_index in wood_mi:
            vs = list(p.vertices)
            edges.update(tuple(sorted((vs[i], vs[(i + 1) % len(vs)]))) for i in range(len(vs)))
    ev.to_mesh_clear()
    E = np.array(sorted(edges))
    A, B = co[E[:, 0]], co[E[:, 1]]
    for nm, (x0, ya, _) in (('grip', GRIP), ('forend', FOREND)):
        # exact section: wood edges crossing the plane x = x0 (Blender x is three.js x)
        m = (A[:, 0] - x0) * (B[:, 0] - x0) < 0
        t = (x0 - A[m, 0]) / (B[m, 0] - A[m, 0])
        P = A[m] + (B[m] - A[m]) * t[:, None]
        y3, z3 = P[:, 2], -P[:, 1]
        print(f'  section {nm} x={x0}: wood y[{y3.min():.4f},{y3.max():.4f}] z[{z3.min():.4f},{z3.max():.4f}]'
              f' -> height {y3.max() - y3.min():.4f}, width {z3.max() - z3.min():.4f}')
        band = np.abs(y3 - ya) < 0.0035
        if band.any():
            print(f'    at the anchor height y={ya}: width {z3[band].max() - z3[band].min():.4f}')


def preview():
    reset()
    path = K.OUT + f'{NAME}.glb'
    if not import_glb(path):
        reset()
        path = K.EXPORT + f'{NAME}_raw.glb'
        import_glb(path)
    print('previewing', path, os.path.getsize(path))
    verify_scene(NAME)
    print_sections()
    cam, _ = preview_rig('outdoor')
    render_shots(cam, SHOTS, NAME)


def build_and_export():
    build_rifle()
    objs = finish_rifle()
    if QUICK:
        cam, _ = preview_rig('outdoor')
        render_shots(cam, SHOTS, 'quick_' + NAME)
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
