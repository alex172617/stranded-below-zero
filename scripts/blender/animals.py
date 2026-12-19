"""
STRANDED: BELOW ZERO -- procedural wildlife for the interior-Alaska winter map, built in Blender from code:
an adult cow moose (no antlers: ADF&G, only bulls grow them), an adult caribou cow (with short slender
antlers: both sexes grow them and cows keep theirs through winter), a snowshoe hare in its white
winter pelage with dark ear tips, and an adult grizzly (Ursus arctos horribilis: shoulder hump, dished
face, short round ears, long pale front claws, plantigrade feet, grizzled cape). Rigged, skinned and
animated; no external textures, scans or models.

Runs headless only (5.x):

    blender --background --factory-startup --python scripts/blender/animals.py -- --all
    blender --background --factory-startup --python scripts/blender/animals.py -- moose hare [--nopack] [--nopreview]
    blender --background --factory-startup --python scripts/blender/animals.py -- grizzly

Building a subset only rewrites those animals' glb, previews and animals.json entries (the JSON is merged).

Method: every animal is a smooth union of anatomically placed primitives (round cones along the limb
bones, ellipsoids for the trunk, head and ears) sampled into a signed distance field, meshed with surface
nets, then decimated with X symmetry to the triangle budget and shaded smooth. Skin weights come from the
same primitives (each primitive belongs to one bone or is shared along a spine chain), are smoothed over
the surface and limited to 4 influences. Coat colour is a vertex colour (COLOR_0) from rest position and
bone membership, with low-frequency noise; one fur-like Principled material plus a glossy eye material.
Walk and run cycles are solved per frame: hoof targets follow an in-place stance/swing path whose stance
speed equals stride / duration (so feet do not skate when the game moves the object at that speed),
then analytic leg IK places the joints and the result is keyed as plain FK quaternions.

Coordinates (Blender): +Y = forward (nose), +X = the animal's right, +Z = up, metres, ground at z = 0,
origin on the ground between the four feet. The glTF exporter turns this into three.js space with the
head towards -Z.

Exported node contract (public/assets/models/<animal>.glb):
  moose | caribou | hare | grizzly
                           root node (the armature object); the game moves/rotates this node
    root                   root joint at the origin, never animated (in-place locomotion)
      hips ...             the skeleton (moose/caribou/grizzly 30 joints, hare 25; the grizzly keeps the
                           ungulate leg bone names: mc/fhoof = front paw/toes, mt/hhoof = hind sole/toes)
    <animal>_body          holds the skinned mesh: materials <animal>_coat (COLOR_0 vertex colour,
                           rough fur) and <animal>_eye (dark, glossy); after gltfpack the mesh itself
                           sits on an unnamed child node of <animal>_body
Animations (separate glTF animations, all seamless loops: the first and last frames are identical):
  moose, caribou, grizzly: idle, walk, run, graze          hare: idle (sitting), hop
  (grizzly graze: head down sniffing the snow, two raking strokes with the right forepaw)
Locomotion strides (distance travelled per cycle at the speed that keeps the feet planted):
  moose    walk 34 fr = 1.133 s, 1.60 m (1.41 m/s, 4-beat lateral walk)   run 18 fr = 0.600 s, 2.60 m (4.33 m/s, trot)
  caribou  walk 26 fr = 0.867 s, 1.12 m (1.29 m/s, 4-beat lateral walk)   run 15 fr = 0.500 s, 1.90 m (3.80 m/s, trot)
  hare     hop  12 fr = 0.400 s, 0.80 m (2.00 m/s, bounding hop)
  grizzly  walk 32 fr = 1.067 s, 1.30 m (1.22 m/s, rolling 4-beat lateral walk)   run 15 fr = 0.500 s, 2.50 m (5.00 m/s, rotary gallop)
  idle and graze loops are 120 fr = 4.0 s (30 fps). The same numbers are written to
  public/assets/models/animals.json and printed at the end of the run.
gltfpack drops animation tracks that never leave the rest pose (root, pelvis), so clips have fewer
tracks than joints; three.js restores those bones to rest when cross-fading.

Raw exports go to assets-src/animals/ (gitignored), previews to assets-src/animals/preview/
(<animal>.png: idle side / 3/4, walk, run, graze, head; <animal>_gait.png: walk and run or hop at
quarter phases), packed models (gltfpack -cc -kn -km) to public/assets/models/.
"""
import bpy, bmesh, math, os, sys, json, subprocess, time
import numpy as np
from mathutils import Vector, Matrix, Quaternion, Euler, noise

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..')) + os.sep
SRC = ROOT + 'assets-src/animals/'
PREVIEW = SRC + 'preview/'
OUT_DIR = ROOT + 'public/assets/models/'
GLTFPACK = ROOT + 'node_modules/.bin/gltfpack'
FPS = 30
ANIMALS = ('moose', 'caribou', 'hare', 'grizzly')

# --------------------------------------------------------------------------
# small maths helpers
# --------------------------------------------------------------------------
D2R = math.pi / 180.0


def clamp(x, a, b):
    return a if x < a else b if x > b else x


def smoothstep(e0, e1, x):
    t = np.clip((x - e0) / (e1 - e0), 0.0, 1.0)
    return t * t * (3 - 2 * t)


def bump(ph, c, w):
    """Smooth periodic bump (0..1) centred at phase c with half-width w, phase in [0, 1)."""
    d = (ph - c + 0.5) % 1.0 - 0.5
    return 0.5 * (1 + math.cos(math.pi * d / w)) if abs(d) < w else 0.0


def rot2(v, a):
    """Rotate a 2D (y, z) vector by angle a (radians), counter-clockwise from +y towards +z."""
    c, s = math.cos(a), math.sin(a)
    return (v[0] * c - v[1] * s, v[0] * s + v[1] * c)


def ang2(v):
    return math.atan2(v[1], v[0])


def cross2(a, b):
    return a[0] * b[1] - a[1] * b[0]


def qx(deg):
    return Quaternion((1, 0, 0), deg * D2R)


def qy(deg):
    return Quaternion((0, 1, 0), deg * D2R)


def qz(deg):
    return Quaternion((0, 0, 1), deg * D2R)


# --------------------------------------------------------------------------
# signed distance primitives (numpy, float32)
# --------------------------------------------------------------------------
def sd_round_cone(P, a, b, r1, r2):
    """Inigo Quilez's exact round cone (capsule with different end radii)."""
    ba = b - a
    l2 = float(ba @ ba)
    if l2 < 1e-10:                     # a sphere
        return np.linalg.norm(P - a, axis=-1) - r1
    rr = r1 - r2
    a2 = l2 - rr * rr
    il2 = 1.0 / l2
    pa = P - a
    y = pa @ ba
    z = y - l2
    x = pa * l2 - y[..., None] * ba
    x2 = np.einsum('...i,...i->...', x, x)
    y2 = y * y * l2
    z2 = z * z * l2
    k = np.sign(rr) * rr * rr * x2
    d1 = np.sqrt(x2 + z2) * il2 - r2
    d2 = np.sqrt(x2 + y2) * il2 - r1
    d3 = (np.sqrt(np.maximum(x2 * a2 * il2, 0)) + y * rr) * il2 - r1
    return np.where(np.sign(z) * a2 * z2 > k, d1, np.where(np.sign(y) * a2 * y2 < k, d2, d3))


def sd_ellipsoid(P, c, r, M):
    q = (P - c) @ M
    k0 = np.linalg.norm(q / r, axis=-1)
    k1 = np.linalg.norm(q / (r * r), axis=-1)
    return k0 * (k0 - 1.0) / np.maximum(k1, 1e-9)


def smin(a, b, k):
    if k <= 0:
        return np.minimum(a, b)
    h = np.maximum(k - np.abs(a - b), 0.0) / k
    return np.minimum(a, b) - h * h * k * 0.25


class Prim:
    """One SDF primitive. bones: a bone name or a list (shared along a chain by distance)."""

    def __init__(self, kind, bones, k=0.03, sub=False, sx=1.0, w=1.0, **g):
        self.kind, self.k, self.sub, self.sx, self.w = kind, k, sub, sx, w
        self.bones = [bones] if isinstance(bones, str) else list(bones)
        f = lambda v: np.array(v, np.float32)
        if kind == 'cone':
            self.a, self.b, self.r1, self.r2 = f(g['a']), f(g['b']), float(g['r1']), float(g['r2'])
            rmax = max(self.r1, self.r2)
            self.lo = np.minimum(self.a, self.b) - rmax
            self.hi = np.maximum(self.a, self.b) + rmax
            self.cx = 0.5 * (self.a[0] + self.b[0])
        elif kind == 'ell':
            self.c, self.r = f(g['c']), f(g['r'])
            rot = g.get('rot', (0, 0, 0))
            self.M = np.array(Euler([v * D2R for v in rot], 'XYZ').to_matrix(), np.float32)
            self.lo, self.hi = self.c - self.r.max(), self.c + self.r.max()
            self.cx = self.c[0]
        else:
            raise ValueError(kind)

    def sdf(self, P):
        if self.sx != 1.0:
            P = P.copy()
            P[..., 0] = self.cx + (P[..., 0] - self.cx) / self.sx
        if self.kind == 'cone':
            d = sd_round_cone(P, self.a, self.b, self.r1, self.r2)
        else:
            d = sd_ellipsoid(P, self.c, self.r, self.M)
        return d * min(1.0, self.sx)


def cone(bones, a, b, r1, r2, k=0.03, **kw):
    return Prim('cone', bones, k=k, a=a, b=b, r1=r1, r2=r2, **kw)


def ell(bones, c, r, rot=(0, 0, 0), k=0.03, **kw):
    return Prim('ell', bones, k=k, c=c, r=r, rot=rot, **kw)


def field_eval(prims, P):
    F = np.full(P.shape[:-1], 1.0, np.float32)
    for p in prims:
        d = p.sdf(P)
        F = np.maximum(F, -d) if p.sub else smin(F, d, p.k)
    return F


def build_field(prims, h):
    pad = 4 * h + 0.02
    lo = np.min([p.lo - p.k for p in prims], 0) - pad
    hi = np.max([p.hi + p.k for p in prims], 0) + pad
    xm = max(abs(lo[0]), abs(hi[0]))
    nx = int(math.ceil(2 * xm / h)) + 2
    xs = ((np.arange(nx) - (nx - 1) / 2) * h).astype(np.float32)   # symmetric about x = 0
    lo[2] = -2 * h
    ys = (lo[1] + np.arange(int(math.ceil((hi[1] - lo[1]) / h)) + 1) * h).astype(np.float32)
    zs = (lo[2] + np.arange(int(math.ceil((hi[2] - lo[2]) / h)) + 1) * h).astype(np.float32)
    F = np.full((len(xs), len(ys), len(zs)), 1.0, np.float32)
    for p in prims:
        m = p.k + 3 * h + 0.01
        sl = []
        for ax, arr in enumerate((xs, ys, zs)):
            i0 = max(int(np.searchsorted(arr, p.lo[ax] - m)) - 1, 0)
            i1 = min(int(np.searchsorted(arr, p.hi[ax] + m)) + 1, len(arr))
            sl.append(slice(i0, i1))
        X, Y, Z = np.meshgrid(xs[sl[0]], ys[sl[1]], zs[sl[2]], indexing='ij')
        P = np.stack((X, Y, Z), -1)
        d = p.sdf(P)
        sub = F[tuple(sl)]
        F[tuple(sl)] = np.maximum(sub, -d) if p.sub else smin(sub, d, p.k)
    # flat soles: nothing below the ground plane
    Z = zs[None, None, :]
    F = np.maximum(F, -Z)
    return F, np.array((xs[0], ys[0], zs[0]), np.float64)


def surface_nets(F, origin, h):
    """Naive surface nets: one vertex per sign-changing cell, one quad per sign-changing edge."""
    cs = tuple(n - 1 for n in F.shape)
    ncell = cs[0] * cs[1] * cs[2]
    acc = np.zeros((ncell, 3))
    cnt = np.zeros(ncell)
    neg = F < 0
    edges = []
    for ax in range(3):
        o1, o2 = (ax + 1) % 3, (ax + 2) % 3
        s0 = [slice(None)] * 3
        s1 = [slice(None)] * 3
        s0[ax] = slice(0, -1)
        s1[ax] = slice(1, None)
        I = np.nonzero(neg[tuple(s0)] != neg[tuple(s1)])
        f0 = F[tuple(s0)][I].astype(np.float64)
        f1 = F[tuple(s1)][I].astype(np.float64)
        t = f0 / (f0 - f1)
        pos = np.stack(I, -1).astype(np.float64)
        pos[:, ax] += t
        for d1 in (0, 1):
            for d2 in (0, 1):
                c = [I[0].astype(np.int64), I[1].astype(np.int64), I[2].astype(np.int64)]
                c[o1] = c[o1] - d1
                c[o2] = c[o2] - d2
                ok = (c[o1] >= 0) & (c[o1] < cs[o1]) & (c[o2] >= 0) & (c[o2] < cs[o2])
                lin = np.ravel_multi_index((c[0][ok], c[1][ok], c[2][ok]), cs)
                for j in range(3):
                    acc[:, j] += np.bincount(lin, weights=pos[ok, j], minlength=ncell)
                cnt += np.bincount(lin, minlength=ncell)
        edges.append((ax, I, f0 < 0))
    active = cnt > 0
    vid = np.full(ncell, -1, np.int64)
    vid[active] = np.arange(int(active.sum()))
    verts = origin + acc[active] / cnt[active, None] * h
    quads = []
    for ax, I, inside0 in edges:
        o1, o2 = (ax + 1) % 3, (ax + 2) % 3
        ok = (I[o1] >= 1) & (I[o1] <= cs[o1] - 1) & (I[o2] >= 1) & (I[o2] <= cs[o2] - 1) & (I[ax] < cs[ax])
        base = [I[0][ok].astype(np.int64), I[1][ok].astype(np.int64), I[2][ok].astype(np.int64)]
        ins = inside0[ok]

        def cell(d1, d2):
            c = [b.copy() for b in base]
            c[o1] -= d1
            c[o2] -= d2
            return vid[np.ravel_multi_index(tuple(c), cs)]
        q = np.stack([cell(1, 1), cell(0, 1), cell(0, 0), cell(1, 0)], -1)
        q[~ins] = q[~ins][:, ::-1]
        quads.append(q)
    quads = np.concatenate(quads)
    quads = quads[(quads >= 0).all(1)]
    return verts, quads


# --------------------------------------------------------------------------
# Blender scene helpers
# --------------------------------------------------------------------------
def scene():
    sc = bpy.context.scene
    sc.render.fps = FPS
    sc.render.fps_base = 1.0
    return sc


def collection(name):
    sc = scene()
    coll = bpy.data.collections.get(name)
    if coll is None:
        coll = bpy.data.collections.new(name)
        sc.collection.children.link(coll)
    for o in list(coll.objects):
        bpy.data.objects.remove(o)
    return coll


def apply_modifiers(ob):
    dg = bpy.context.evaluated_depsgraph_get()
    dg.update()
    ev = ob.evaluated_get(dg)
    me = bpy.data.meshes.new_from_object(ev)
    old = ob.data
    ob.modifiers.clear()
    ob.data = me
    nm = old.name
    if old.users == 0:
        bpy.data.meshes.remove(old)
    me.name = nm


def tri_count(me):
    me.calc_loop_triangles()
    return len(me.loop_triangles)


def mesh_from_numpy(name, verts, faces, coll):
    me = bpy.data.meshes.new(name)
    me.from_pydata(verts.tolist(), [], faces.tolist())
    me.update()
    ob = bpy.data.objects.new(name, me)
    coll.objects.link(ob)
    return ob


def make_material(name, rough, color=None, use_vcol=True):
    m = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    for n in list(nt.nodes):
        nt.nodes.remove(n)
    out = nt.nodes.new('ShaderNodeOutputMaterial')
    bsdf = nt.nodes.new('ShaderNodeBsdfPrincipled')
    nt.links.new(bsdf.outputs[0], out.inputs['Surface'])
    bsdf.inputs['Roughness'].default_value = rough
    if use_vcol:
        vc = nt.nodes.new('ShaderNodeVertexColor')
        vc.layer_name = 'Color'
        nt.links.new(vc.outputs['Color'], bsdf.inputs['Base Color'])
    else:
        bsdf.inputs['Base Color'].default_value = (*color, 1.0)
    return m


def tube_bm(bm, pts, radii, n=6):
    """Low-poly tapered tube along a polyline (closed at the tip, open base hidden in the head)."""
    pts = [Vector(p) for p in pts]
    rings = []
    prev_side = None
    for i, p in enumerate(pts):
        t = (pts[min(i + 1, len(pts) - 1)] - pts[max(i - 1, 0)]).normalized()
        side = (prev_side - t * prev_side.dot(t)).normalized() if prev_side else t.orthogonal().normalized()
        prev_side = side
        up = t.cross(side)
        if i == len(pts) - 1:
            rings.append([bm.verts.new(p)])
            continue
        r = radii[i]
        rings.append([bm.verts.new(p + r * (math.cos(2 * math.pi * j / n) * side + math.sin(2 * math.pi * j / n) * up))
                      for j in range(n)])
    faces = []
    for a, b in zip(rings[:-1], rings[1:]):
        for j in range(n):
            if len(b) == 1:
                faces.append(bm.faces.new((a[j], a[(j + 1) % n], b[0])))
            else:
                faces.append(bm.faces.new((a[j], a[(j + 1) % n], b[(j + 1) % n], b[j])))
    faces.append(bm.faces.new(list(reversed(rings[0]))))
    return faces


# --------------------------------------------------------------------------
# rig: skeleton definition, my own FK, per-frame keying
# --------------------------------------------------------------------------
class Skel:
    def __init__(self):
        self.bones = []          # (name, head, tail, parent, connect, deform)
        self.index = {}

    def add(self, name, head, tail, parent=None, connect=False, deform=True):
        if connect and parent:
            head = self.tail(parent)
        self.index[name] = len(self.bones)
        self.bones.append((name, Vector(head), Vector(tail), parent, connect, deform))

    def head(self, n):
        return self.bones[self.index[n]][1]

    def tail(self, n):
        return self.bones[self.index[n]][2]

    def names(self, deform_only=False):
        return [b[0] for b in self.bones if b[5] or not deform_only]


def build_armature(name, coll, skel):
    data = bpy.data.armatures.new(name + '_rig')
    ob = bpy.data.objects.new(name, data)
    coll.objects.link(ob)
    vl = bpy.context.view_layer
    for o in vl.objects:
        o.select_set(False)
    vl.objects.active = ob
    ob.select_set(True)
    bpy.ops.object.mode_set(mode='EDIT')
    ebs = {}
    for (n, h, t, par, con, dfm) in skel.bones:
        eb = data.edit_bones.new(n)
        eb.head, eb.tail = h, t
        eb.roll = 0.0
        eb.use_deform = dfm
        if par:
            eb.parent = ebs[par]
            eb.use_connect = con
        ebs[n] = eb
    bpy.ops.object.mode_set(mode='OBJECT')
    data.display_type = 'STICK'
    for pb in ob.pose.bones:
        pb.rotation_mode = 'QUATERNION'
    return ob


class Rig:
    def __init__(self, arm, skel):
        self.arm, self.skel = arm, skel
        self.order = skel.names()
        self.rest = {n: arm.data.bones[n].matrix_local.copy() for n in self.order}
        self.rest_inv = {n: m.inverted() for n, m in self.rest.items()}
        self.parent = {b[0]: b[3] for b in skel.bones}
        self.connect = {b[0]: b[4] for b in skel.bones}
        self.length = {n: arm.data.bones[n].length for n in self.order}

    def m0(self, n, posed):
        """Armature-space matrix of bone n with an identity basis under its posed parent."""
        p = self.parent[n]
        if p is None:
            return self.rest[n].copy()
        return posed[p] @ self.rest_inv[p] @ self.rest[n]

    def delta_basis(self, n, q, off=None, scale=None):
        """Basis for a rotation q expressed in armature axes (about the bone head), an armature-axis
        offset and an optional uniform scale."""
        R = self.rest[n].to_3x3()
        rq = (R.inverted() @ q.to_matrix() @ R).to_4x4()
        if scale is not None:
            rq = rq @ Matrix.Diagonal((scale, scale, scale, 1.0))
        if off is not None:
            rq = Matrix.Translation(R.inverted() @ Vector(off)) @ rq
        return rq

    def basis_from_points(self, n, posed, head, tail):
        M0 = self.m0(n, posed)
        cur = (M0.to_3x3() @ Vector((0, 1, 0))).normalized()
        q = cur.rotation_difference((tail - head).normalized())
        D = Matrix.Translation(head) @ (q.to_matrix() @ M0.to_3x3()).to_4x4()
        return M0.inverted() @ D


def key_pose(arm, basis, frame, prev_q, loc_bones=(), scale_bones=()):
    for pb in arm.pose.bones:
        B = basis.get(pb.name, Matrix.Identity(4))
        loc, q, sca = B.decompose()
        if pb.name in prev_q and prev_q[pb.name].dot(q) < 0:
            q = -q
        prev_q[pb.name] = q
        pb.rotation_quaternion = q
        pb.location = loc if pb.name in loc_bones else Vector()
        pb.scale = sca if pb.name in scale_bones else Vector((1, 1, 1))
        pb.keyframe_insert('rotation_quaternion', frame=frame, group=pb.name)
        if pb.name in loc_bones:
            pb.keyframe_insert('location', frame=frame, group=pb.name)
        if pb.name in scale_bones:
            pb.keyframe_insert('scale', frame=frame, group=pb.name)


def bake_action(arm, name, frames, pose_fn, loc_bones=(), scale_bones=()):
    """pose_fn(t_seconds, phase) -> {bone: basis}; keys frames 0..frames (last == first)."""
    ad = arm.animation_data or arm.animation_data_create()
    act = bpy.data.actions.new(arm.name + '_' + name)
    ad.action = act
    prev_q = {}
    for f in range(frames + 1):
        ph = (f % frames) / frames
        key_pose(arm, pose_fn(ph * frames / FPS, ph), f, prev_q, loc_bones, scale_bones)
    try:
        for fc in act.fcurves:
            for kp in fc.keyframe_points:
                kp.interpolation = 'LINEAR'
    except AttributeError:
        for layer in act.layers:
            for strip in layer.strips:
                for cb in strip.channelbags:
                    for fc in cb.fcurves:
                        for kp in fc.keyframe_points:
                            kp.interpolation = 'LINEAR'
    tr = ad.nla_tracks.new()
    tr.name = name
    st = tr.strips.new(name, 0, act)
    st.name = name
    ad.action = None
    return act


# --------------------------------------------------------------------------
# skin weights
# --------------------------------------------------------------------------
def seg_dist(P, a, b):
    a = np.array(a, np.float64)
    b = np.array(b, np.float64)
    ab = b - a
    t = np.clip(((P - a) @ ab) / max(ab @ ab, 1e-12), 0, 1)
    return np.linalg.norm(P - (a + t[:, None] * ab), axis=1)


def compute_weights(P, prims, skel, tau, sigma, edges, smooth_iter=3):
    names = skel.names(deform_only=True)
    col = {n: i for i, n in enumerate(names)}
    W = np.zeros((len(P), len(names)))
    P32 = P.astype(np.float32)
    for p in prims:
        if p.sub:
            continue
        d = p.sdf(P32).astype(np.float64)
        g = np.exp(-np.maximum(d, 0.0) / tau) * p.w
        if len(p.bones) == 1:
            W[:, col[p.bones[0]]] += g
        else:
            D = np.stack([seg_dist(P, skel.head(b), skel.tail(b)) for b in p.bones], 1)
            s = np.exp(-(D - D.min(1, keepdims=True)) / sigma)
            s /= s.sum(1, keepdims=True)
            for j, b in enumerate(p.bones):
                W[:, col[b]] += g * s[:, j]
    W /= np.maximum(W.sum(1, keepdims=True), 1e-12)
    # smooth over the surface
    if len(edges):
        e0, e1 = edges[:, 0], edges[:, 1]
        for _ in range(smooth_iter):
            acc = np.zeros_like(W)
            cnt = np.zeros(len(P))
            np.add.at(acc, e0, W[e1])
            np.add.at(acc, e1, W[e0])
            np.add.at(cnt, e0, 1)
            np.add.at(cnt, e1, 1)
            W = 0.5 * W + 0.5 * acc / np.maximum(cnt, 1)[:, None]
    # limit to 4 influences
    idx = np.argsort(-W, axis=1)
    keep = np.zeros_like(W, bool)
    np.put_along_axis(keep, idx[:, :4], True, axis=1)
    W = np.where(keep, W, 0.0)
    W = np.where(W < 0.01, 0.0, W)
    W /= np.maximum(W.sum(1, keepdims=True), 1e-12)
    return names, W


# --------------------------------------------------------------------------
# generic model builder
# --------------------------------------------------------------------------
def build_model(spec, coll):
    name = spec['name']
    t0 = time.time()
    prims = spec['prims']
    F, origin = build_field(prims, spec['h'])
    verts, quads = surface_nets(F, origin, spec['h'])
    print(f'[{name}] field {F.shape} -> {len(verts)} verts {len(quads)} quads in {time.time() - t0:.1f}s')
    old = bpy.data.meshes.get(name + '_body')
    if old:
        bpy.data.meshes.remove(old)
    ob = mesh_from_numpy(name + '_body', verts, quads, coll)
    # decimate to the triangle budget, symmetric about X
    target = spec['tris'] - spec.get('extra_tris', 0)
    for attempt in range(4):
        n = tri_count(ob.data)
        if n <= target:
            break
        md = ob.modifiers.new('dec', 'DECIMATE')
        md.decimate_type = 'COLLAPSE'
        md.ratio = target / n * (0.995 if attempt == 0 else 0.97)
        md.use_symmetry = True
        md.symmetry_axis = 'X'
        md.use_collapse_triangulate = True
        apply_modifiers(ob)
    me = ob.data
    print(f'[{name}] decimated body: {tri_count(me)} tris')
    # extras (eyes, antlers) appended in a bmesh; remember which vertices are rigid to the head
    bm = bmesh.new()
    bm.from_mesh(me)
    nbody = len(bm.verts)
    bm.faces.ensure_lookup_table()
    for f in bm.faces:
        f.material_index = 0
    rigid = {}       # vertex index -> bone
    extra_col = {}   # vertex index -> colour
    for (c, r, bone, segs) in eye_positions(spec):
        res = bmesh.ops.create_uvsphere(bm, u_segments=segs[0], v_segments=segs[1], radius=r)
        for v in res['verts']:
            v.co = v.co * Vector((0.8, 1.0, 1.0)) + c
            rigid[v] = bone
            extra_col[v] = (0.01, 0.008, 0.007)
        for f in {f for v in res['verts'] for f in v.link_faces}:
            f.material_index = 1
    if spec.get('extras'):
        for v, bone, colr in spec['extras'](bm):
            rigid[v] = bone
            extra_col[v] = colr
    bm.verts.index_update()
    rigid = {v.index: b for v, b in rigid.items()}
    extra_col = {v.index: c for v, c in extra_col.items()}
    me.materials.clear()
    me.materials.append(make_material(name + '_coat', spec.get('rough', 0.88)))
    me.materials.append(make_material(name + '_eye', 0.08, (0.006, 0.005, 0.004), use_vcol=False))
    bm.to_mesh(me)
    bm.free()
    if me.validate(verbose=False):
        print(f'[{name}] mesh validate() fixed problems')
    me.polygons.foreach_set('use_smooth', [True] * len(me.polygons))
    me.update()
    P = np.array([v.co[:] for v in me.vertices])
    edges = np.array([e.vertices[:] for e in me.edges], np.int64)
    # skin weights (body from primitives, extras rigid)
    names, W = compute_weights(P[:nbody], prims, spec['skel'], spec['tau'], spec['sigma'],
                               edges[(edges < nbody).all(1)])
    Wall = np.zeros((len(P), len(names)))
    Wall[:nbody] = W
    for i, b in rigid.items():
        Wall[i, names.index(b)] = 1.0
    for j, n in enumerate(names):
        vg = ob.vertex_groups.new(name=n)
        for i in np.nonzero(Wall[:, j] > 0)[0]:
            vg.add([int(i)], float(Wall[i, j]), 'REPLACE')
    # coat colour
    C = spec['color'](P, {n: Wall[:, j] for j, n in enumerate(names)})
    for i, c in extra_col.items():
        C[i] = c
    ca = me.color_attributes.new('Color', 'FLOAT_COLOR', 'POINT')
    ca.data.foreach_set('color', np.concatenate([C, np.ones((len(C), 1))], 1).astype(np.float32).ravel())
    me.color_attributes.active_color = ca
    me.color_attributes.render_color_index = 0
    print(f'[{name}] mesh total {tri_count(me)} tris, {len(me.vertices)} verts, {time.time() - t0:.1f}s')
    return ob


def eye_positions(spec):
    """Eyes sit on the head surface: march outward in +X at the given (y, z) until the field is 0."""
    out = []
    for (y, z, r, bone, segs) in spec.get('eyes', ()):
        xs = np.linspace(0, 0.5, 2001, dtype=np.float32)
        P = np.stack([xs, np.full_like(xs, y), np.full_like(xs, z)], 1)
        F = field_eval(spec['prims'], P)
        i = int(np.argmax(F > 0))
        x = float(xs[i]) - r * 0.45
        for s in (-1, 1):
            out.append((Vector((s * x, y, z)), r, bone, segs))
    return out


def noise3(P, scale, octaves=2):
    return np.array([noise.fractal(Vector(p) * scale, 0.5, 2.0, octaves) for p in P])


# --------------------------------------------------------------------------
# quadruped (ungulate) locomotion
# --------------------------------------------------------------------------
LEGS = ('FL', 'FR', 'HL', 'HR')


def side_of(leg):
    return 'L' if leg[1] == 'L' else 'R'


class Ungulate:
    """Analytic leg IK for an ungulate rig.
    fore chain: scap (head fixed on chest) -> humerus -> radius -> mc -> fhoof
    hind chain: pelvis (rigid on hips) -> femur -> tibia -> mt -> hhoof"""

    def __init__(self, rig):
        self.rig = rig
        sk = rig.skel
        self.rest = {}
        self.reach_err = 0.0
        self.leg_err = {}
        for leg in LEGS:
            s = side_of(leg)
            if leg[0] == 'F':
                chain = ['scap_' + s, 'humerus_' + s, 'radius_' + s, 'mc_' + s, 'fhoof_' + s]
            else:
                chain = ['pelvis_' + s, 'femur_' + s, 'tibia_' + s, 'mt_' + s, 'hhoof_' + s]
            J = [sk.head(chain[0])] + [sk.tail(b) for b in chain]   # 6 joints
            yz = [(j.y, j.z) for j in J]
            L2 = [math.dist(yz[i], yz[i + 1]) for i in range(5)]
            d = dict(chain=chain, J=J, yz=yz, L2=L2, xs=[j.x for j in J])
            T, Fk = yz[5], yz[4]
            d['theta0'] = math.atan2(Fk[1] - T[1], T[0] - Fk[0])           # pastern angle below horizontal
            if leg[0] == 'F':
                S, E, C = yz[1], yz[2], yz[3]
                EF = (Fk[0] - E[0], Fk[1] - E[1])
                EC = (C[0] - E[0], C[1] - E[1])
                CF = (Fk[0] - C[0], Fk[1] - C[1])
                d['phi0'] = math.copysign(math.acos(clamp((EC[0] * CF[0] + EC[1] * CF[1]) / (L2[2] * L2[3]), -1, 1)),
                                          cross2(EF, EC))
                d['bend1'] = math.copysign(1, cross2((Fk[0] - S[0], Fk[1] - S[1]), (E[0] - S[0], E[1] - S[1])))
            else:
                H, K, Hk = yz[1], yz[2], yz[3]
                d['mt0'] = ang2((Hk[0] - Fk[0], Hk[1] - Fk[1]))
                d['hf0'] = ang2((H[0] - Fk[0], H[1] - Fk[1]))
                d['bend1'] = math.copysign(1, cross2((Hk[0] - H[0], Hk[1] - H[1]), (K[0] - H[0], K[1] - H[1])))
            self.rest[leg] = d

    def ik2(self, A, T, a, b, bend, stance=True):
        dv = (T[0] - A[0], T[1] - A[1])
        d = math.hypot(*dv)
        dmax, dmin = a + b - 1e-4, abs(a - b) + 1e-4
        if stance and d > dmax:                    # only planted feet matter
            self.reach_err = max(self.reach_err, d - dmax)
        d = clamp(d, dmin, dmax)
        u = (dv[0] / max(math.hypot(*dv), 1e-9), dv[1] / max(math.hypot(*dv), 1e-9))
        al = math.acos(clamp((a * a + d * d - b * b) / (2 * a * d), -1, 1))
        v = rot2(u, bend * al)
        return (A[0] + a * v[0], A[1] + a * v[1])

    def solve(self, leg, posed, foot):
        """foot: dict(dy, dz, dtheta (deg), flex (deg; carpus for fore, metatarsus tilt for hind), swing (deg))
        returns {bone: basis} for the chain and updates posed."""
        rig, d = self.rig, self.rest[leg]
        chain, L2 = d['chain'], d['L2']
        out = {}
        e0 = self.reach_err
        self.reach_err = 0.0
        # anchor bone
        b0 = chain[0]
        M0 = rig.m0(b0, posed)
        head = M0.translation.copy()
        rest_vec = d['J'][1] - d['J'][0]
        R = M0.to_3x3() @ rig.rest[b0].to_3x3().inverted()      # parent rotation delta
        v = R @ rest_vec
        if leg[0] == 'F':
            v = Quaternion((1, 0, 0), foot.get('scap', 0.0) * D2R) @ v
        top = head + v
        dx = top.x - d['xs'][1]
        A = (top.y, top.z)
        T = (d['yz'][5][0] + foot.get('dy', 0.0), d['yz'][5][1] + foot.get('dz', 0.0))
        th = d['theta0'] + foot.get('dtheta', 0.0) * D2R
        Lp = L2[4]
        Fk = (T[0] - Lp * math.cos(th), T[1] + Lp * math.sin(th))
        if leg[0] == 'F':
            phi = d['phi0'] + foot.get('flex', 0.0) * D2R
            Lr, Lc = L2[2], L2[3]
            Leff = math.sqrt(max(Lr * Lr + Lc * Lc + 2 * Lr * Lc * math.cos(phi), 1e-6))
            E = self.ik2(A, Fk, L2[1], Leff, d['bend1'], foot.get('stance', True))
            ef = (Fk[0] - E[0], Fk[1] - E[1])
            n = math.hypot(*ef)
            ef = (ef[0] / n, ef[1] / n)
            beta = math.acos(clamp((Lr * Lr + Leff * Leff - Lc * Lc) / (2 * Lr * Leff), -1, 1))
            cv = rot2(ef, math.copysign(beta, phi))
            Cj = (E[0] + Lr * cv[0], E[1] + Lr * cv[1])
            # if Fk was unreachable keep the chain rigid from E (feet may float slightly)
            Fk2 = (Cj[0] + Lc * (Fk[0] - Cj[0]) / max(math.dist(Fk, Cj), 1e-9),
                   Cj[1] + Lc * (Fk[1] - Cj[1]) / max(math.dist(Fk, Cj), 1e-9))
            pts2 = [A, E, Cj, Fk2]
        else:
            hf = ang2((A[0] - Fk[0], A[1] - Fk[1]))
            mta = d['mt0'] + 0.45 * (hf - d['hf0']) + foot.get('flex', 0.0) * D2R
            Hk = (Fk[0] + L2[3] * math.cos(mta), Fk[1] + L2[3] * math.sin(mta))
            K = self.ik2(A, Hk, L2[1], L2[2], d['bend1'], foot.get('stance', True))
            kh = (Hk[0] - K[0], Hk[1] - K[1])
            n = math.hypot(*kh)
            Hk2 = (K[0] + L2[2] * kh[0] / n, K[1] + L2[2] * kh[1] / n)
            Fk2 = (Hk2[0] + Fk[0] - Hk[0], Hk2[1] + Fk[1] - Hk[1])
            pts2 = [A, K, Hk2, Fk2]
        self.leg_err[leg] = max(self.leg_err.get(leg, 0.0), self.reach_err)
        self.reach_err = max(e0, self.reach_err)
        Tn = (Fk2[0] + Lp * math.cos(th), Fk2[1] - Lp * math.sin(th))
        pts2.append(Tn)
        pts = [head] + [Vector((d['xs'][i + 1] + dx, p[0], p[1])) for i, p in enumerate(pts2)]
        for i, b in enumerate(chain):
            B = rig.basis_from_points(b, posed, pts[i], pts[i + 1])
            out[b] = B
            posed[b] = rig.m0(b, posed) @ B
        return out


def quad_pose(rig, ung, deltas, feet, loc_bones=('hips',)):
    """deltas: {bone: (Quaternion in armature axes, offset or None, scale or None)}; feet: {leg: dict}."""
    posed, basis = {}, {}
    leg_first = {ung.rest[l]['chain'][0]: l for l in LEGS}
    done = set()
    for n in rig.order:
        if n in done:
            continue
        if n in leg_first:
            leg = leg_first[n]
            out = ung.solve(leg, posed, feet.get(leg, {}))
            basis.update(out)
            done.update(out)
            continue
        q, off, sc = deltas.get(n, (Quaternion(), None, None))
        B = rig.delta_basis(n, q, off, sc)
        basis[n] = B
        posed[n] = rig.m0(n, posed) @ B
    return basis, posed


def gait_feet(g, ph):
    """Foot offsets for an in-place symmetrical gait. g: dict(stride, duty, lift, offsets{leg: phase},
    center{F,H}, flex{F,H}, scap, dtheta_push, dtheta_swing)."""
    feet = {}
    A = g['duty'] * g['stride']
    for leg in LEGS:
        p = (ph - g['offsets'][leg]) % 1.0
        fore = leg[0] == 'F'
        c = g['center'][leg[0]]
        if p < g['duty']:
            s = p / g['duty']
            dy = c + A * (0.5 - s)
            dz = 0.0
            push = smoothstep(0.7, 1.0, s)
            dth = g['dtheta_push'] * push
            flex = g['flex_stance'][leg[0]] * push
        else:
            s = (p - g['duty']) / (1 - g['duty'])
            e = s - math.sin(2 * math.pi * s) / (2 * math.pi)
            dy = c - A / 2 + A * e
            lift_shape = math.sin(math.pi * s ** (0.75 if fore else 0.9))
            dz = g['lift'][leg[0]] * lift_shape
            dth = g['dtheta_push'] * (1 - s) ** 2 + g['dtheta_swing'] * math.sin(math.pi * min(1, s * 1.15)) ** 1.2
            flex = g['flex'][leg[0]] * math.sin(math.pi * min(1.0, s ** 0.8 * 1.05)) ** 1.0
        feet[leg] = dict(dy=dy, dz=dz, dtheta=dth, flex=flex, stance=p < g['duty'],
                         scap=g['scap'] * (dy - c) / max(A / 2, 1e-6) if fore else 0.0)
    return feet


def head_reach(rig, ung, deltas_fn, target_z, lo=0.0, hi=1.0):
    """Bisection on a 0..1 blend so that the head bone's tail reaches target_z."""
    def tip_z(a):
        _, posed = quad_pose(rig, ung, deltas_fn(a), {})
        return (posed['head'] @ Vector((0, rig.length['head'], 0))).z
    zlo, zhi = tip_z(lo), tip_z(hi)
    for _ in range(40):
        m = 0.5 * (lo + hi)
        zm = tip_z(m)
        if (zm - target_z) * (zlo - target_z) > 0:
            lo, zlo = m, zm
        else:
            hi = m
    return 0.5 * (lo + hi)


def make_quadruped_anims(arm, spec):
    rig = Rig(arm, spec['skel'])
    ung = Ungulate(rig)
    A = spec['anim']
    info = {}

    # ---- idle: breathing, ear flicks, slow head movement, tail flick
    def idle(t, ph):
        br = 0.5 - 0.5 * math.cos(2 * math.pi * ph)
        d = {
            'hips': (qx(0.25 * br), (0, 0, 0.004 * br), None),
            'belly': (Quaternion(), None, 1.0 + A['breath'] * br),
            'neck1': (qx(2.5 * math.sin(2 * math.pi * ph)) @ qz(3.0 * math.sin(2 * math.pi * ph + 0.6)), None, None),
            'neck2': (qz(4.0 * math.sin(2 * math.pi * ph + 1.1)), None, None),
            'head': (qx(2.0 * math.sin(4 * math.pi * ph + 0.3)) @ qz(3.0 * math.sin(2 * math.pi * ph + 1.6)), None, None),
            'ear_R': (qx(-28 * bump(ph, 0.28, 0.05)) @ qy(20 * bump(ph, 0.29, 0.06)), None, None),
            'ear_L': (qx(-25 * bump(ph, 0.71, 0.05)) @ qz(-18 * bump(ph, 0.62, 0.12)), None, None),
            'tail': (qz(25 * bump(ph, 0.5, 0.07) * math.sin(6 * math.pi * ph)), None, None),
        }
        return quad_pose(rig, ung, d, {})[0]

    def gait(gname):
        g = A[gname]

        def fn(t, ph):
            feet = gait_feet(g, ph)
            w = g.get('freq', 2) * 2 * math.pi * ph     # bob/surge/nod: twice per cycle (walk, trot), once (gallop)
            d = {
                'hips': (qx(g['pitch'] * math.sin(2 * math.pi * ph + g.get('pitch_ph', 0))) @ qy(g['roll'] * math.sin(2 * math.pi * ph)),
                         (0, g['surge'] * math.sin(w), -g['bob'] * math.cos(w - g.get('bob_ph', 0)) - g.get('drop', 0)), None),
                'chest': (qx(-g['pitch'] * 0.6 * math.sin(2 * math.pi * ph + g.get('pitch_ph', 0))), None, None),
                'neck1': (qx(g['neck_pitch'] + g['nod'] * math.sin(w + g.get('nod_ph', 0.8))), None, None),
                'neck2': (qz(g.get('yaw', 1.0) * math.sin(2 * math.pi * ph)), None, None),
                'head': (qx(g.get('head_pitch', 0) - g['nod'] * 0.5 * math.sin(w + g.get('nod_ph', 0.8))), None, None),
                'ear_L': (qx(g.get('ear', 0) + 4 * math.sin(w + 1.2)), None, None),
                'ear_R': (qx(g.get('ear', 0) + 4 * math.sin(w + 1.6)), None, None),
                'tail': (qz(g.get('tail_sway', 6) * math.sin(2 * math.pi * ph)) @ qx(g.get('tail_up', 0)), None, None),
                'belly': (Quaternion(), None, 1.0 + 0.5 * A['breath'] * (0.5 - 0.5 * math.cos(w))),
            }
            return quad_pose(rig, ung, d, feet)[0]
        return fn

    ung.reach_err = 0
    bake_action(arm, 'idle', A['idle_frames'], idle, loc_bones=('hips',), scale_bones=('belly',))
    info['idle'] = dict(duration=A['idle_frames'] / FPS)
    for gname in ('walk', 'run'):
        g = A[gname]
        ung.reach_err = 0
        ung.leg_err = {}
        bake_action(arm, gname, g['frames'], gait(gname), loc_bones=('hips',), scale_bones=('belly',))
        print('   per leg ' + ', '.join(f'{k} {v * 100:.1f}' for k, v in ung.leg_err.items()))
        info[gname] = dict(duration=round(g['frames'] / FPS, 4), stride=g['stride'],
                           speed=round(g['stride'] / (g['frames'] / FPS), 3), gait=g['name'])
        print(f"[{spec['name']}] {gname}: max IK overreach {ung.reach_err * 100:.1f} cm")
    ung.reach_err = 0
    bake_action(arm, 'graze', A['graze_frames'], spec['graze'](rig, ung, quad_pose, head_reach), loc_bones=('hips',), scale_bones=('belly',))
    print(f"[{spec['name']}] graze: max IK overreach {ung.reach_err * 100:.1f} cm")
    info['graze'] = dict(duration=A['graze_frames'] / FPS)
    return info


# --------------------------------------------------------------------------
# MOOSE (adult cow, Alces alces gigas)
# --------------------------------------------------------------------------
def moose_spec():
    sk = Skel()
    sk.add('root', (0, 0, 0), (0, 0.4, 0), deform=False)
    sk.add('hips', (0, -0.10, 1.50), (0, -0.80, 1.48), 'root')
    sk.add('chest', (0, -0.10, 1.50), (0, 0.50, 1.58), 'hips')
    sk.add('belly', (0, -0.08, 1.38), (0, -0.08, 1.12), 'hips')
    sk.add('tail', (0, -0.89, 1.55), (0, -0.95, 1.44), 'hips')
    sk.add('neck1', (0, 0.58, 1.58), (0, 0.84, 1.70), 'chest')
    sk.add('neck2', None, (0, 1.06, 1.80), 'neck1', connect=True)
    sk.add('head', None, (0, 1.58, 1.40), 'neck2', connect=True)
    for s, sx in (('L', -1), ('R', 1)):
        sk.add('ear_' + s, (sx * 0.08, 1.07, 1.93), (sx * 0.22, 1.02, 2.10), 'head')
    for s, sx in (('L', -1), ('R', 1)):
        sk.add('scap_' + s, (sx * 0.12, 0.40, 1.70), (sx * 0.17, 0.68, 1.30), 'chest')
        sk.add('humerus_' + s, None, (sx * 0.17, 0.48, 1.02), 'scap_' + s, True)
        sk.add('radius_' + s, None, (sx * 0.16, 0.52, 0.56), 'humerus_' + s, True)
        sk.add('mc_' + s, None, (sx * 0.16, 0.535, 0.18), 'radius_' + s, True)
        sk.add('fhoof_' + s, None, (sx * 0.16, 0.65, 0.015), 'mc_' + s, True)
        sk.add('pelvis_' + s, (sx * 0.10, -0.50, 1.56), (sx * 0.17, -0.61, 1.33), 'hips')
        sk.add('femur_' + s, None, (sx * 0.18, -0.41, 0.99), 'pelvis_' + s, True)
        sk.add('tibia_' + s, None, (sx * 0.16, -0.75, 0.62), 'femur_' + s, True)
        sk.add('mt_' + s, None, (sx * 0.15, -0.695, 0.18), 'tibia_' + s, True)
        sk.add('hhoof_' + s, None, (sx * 0.15, -0.585, 0.015), 'mt_' + s, True)

    J = lambda n, end='tail': tuple(getattr(sk, end)(n))
    pr = [
        # trunk
        ell(['hips', 'chest', 'belly'], (0, -0.02, 1.42), (0.31, 0.70, 0.36), k=0.0),
        ell(['chest'], (0, 0.38, 1.40), (0.28, 0.44, 0.44), k=0.12),
        ell(['chest'], (0, 0.28, 1.67), (0.15, 0.42, 0.24), k=0.12),                      # hump
        ell(['chest', 'neck1'], (0, 0.66, 1.72), (0.13, 0.30, 0.15), rot=(14, 0, 0), k=0.10),
        ell(['hips'], (0, -0.52, 1.47), (0.26, 0.34, 0.24), rot=(12, 0, 0), k=0.12),     # croup
        ell(['hips'], (0, -0.74, 1.42), (0.20, 0.18, 0.21), k=0.08),                      # rump
        ell(['hips', 'belly'], (0, 0.0, 1.22), (0.26, 0.48, 0.20), k=0.12),               # belly
        # neck and head
        cone(['neck1', 'neck2'], (0, 0.60, 1.50), (0, 1.02, 1.70), 0.28, 0.19, k=0.10, sx=0.74),
        cone(['neck1', 'neck2'], (0, 0.50, 1.70), (0, 1.02, 1.84), 0.14, 0.12, k=0.08, sx=0.9),
        ell(['head'], (0, 1.12, 1.84), (0.11, 0.14, 0.115), k=0.06),                      # cranium
        cone(['head'], (0, 1.16, 1.79), (0, 1.48, 1.46), 0.115, 0.10, k=0.05, sx=0.78),  # face
        ell(['head'], (0, 1.17, 1.72), (0.10, 0.12, 0.10), k=0.05),                       # cheeks
        ell(['head'], (0, 1.525, 1.41), (0.097, 0.125, 0.12), rot=(-45, 0, 0), k=0.05),  # muzzle bulb
        ell(['head'], (0, 1.595, 1.33), (0.085, 0.085, 0.075), rot=(-35, 0, 0), k=0.04), # overhanging lip
        cone(['head'], (0, 1.14, 1.66), (0, 1.43, 1.33), 0.075, 0.045, k=0.04, sx=0.85), # lower jaw
        ell(['neck2', 'head'], (0, 1.06, 1.45), (0.028, 0.06, 0.15), rot=(-12, 0, 0), k=0.05),  # bell
        cone('tail', (0, -0.89, 1.55), (0, -0.94, 1.45), 0.034, 0.024, k=0.03),
    ]
    for s, sx in (('L', -1), ('R', 1)):
        pr += [
            ell('ear_' + s, (sx * 0.175, 1.045, 2.03), (0.062, 0.03, 0.15), rot=(-12, sx * 47, sx * -25), k=0.02),
            cone('humerus_' + s, J('scap_' + s), J('humerus_' + s), 0.15, 0.12, k=0.06, sx=0.75),
            ell(['humerus_' + s, 'radius_' + s], (sx * 0.17, 0.44, 1.03), (0.07, 0.10, 0.10), k=0.04),
            cone('radius_' + s, J('humerus_' + s), J('radius_' + s), 0.09, 0.052, k=0.03, sx=0.8),
            cone(['radius_' + s, 'mc_' + s], J('radius_' + s), J('radius_' + s), 0.058, 0.057, k=0.02, sx=0.85),
            cone('mc_' + s, J('radius_' + s), J('mc_' + s), 0.047, 0.042, k=0.02, sx=0.85),
            cone(['mc_' + s, 'fhoof_' + s], J('mc_' + s), J('mc_' + s), 0.046, 0.045, k=0.02, sx=0.9),
            cone('fhoof_' + s, J('mc_' + s), (sx * 0.16, 0.60, 0.06), 0.045, 0.05, k=0.02),
            ell('fhoof_' + s, (sx * 0.16, 0.59, 0.045), (0.058, 0.085, 0.05), rot=(-12, 0, 0), k=0.02),
            cone('femur_' + s, J('pelvis_' + s), J('femur_' + s), 0.19, 0.13, k=0.08, sx=0.72),
            cone('tibia_' + s, J('femur_' + s), J('tibia_' + s), 0.12, 0.05, k=0.04, sx=0.62),
            ell(['tibia_' + s, 'mt_' + s], (sx * 0.16, -0.795, 0.65), (0.035, 0.05, 0.05), k=0.03),  # point of hock
            cone('mt_' + s, J('tibia_' + s), J('mt_' + s), 0.047, 0.042, k=0.02, sx=0.85),
            cone(['mt_' + s, 'hhoof_' + s], J('mt_' + s), J('mt_' + s), 0.046, 0.045, k=0.02, sx=0.9),
            cone('hhoof_' + s, J('mt_' + s), (sx * 0.15, -0.63, 0.06), 0.045, 0.05, k=0.02),
            ell('hhoof_' + s, (sx * 0.15, -0.64, 0.045), (0.056, 0.083, 0.05), rot=(-12, 0, 0), k=0.02),
        ]

    def color(P, Wb):
        x, y, z = P[:, 0], P[:, 1], P[:, 2]
        base = np.array((0.020, 0.0135, 0.0095))
        C = np.tile(base, (len(P), 1))
        n = noise3(P, 7.0)
        C *= (1 + 0.28 * n)[:, None]
        # browner saddle and face
        top = smoothstep(1.60, 1.85, z) * (1 - smoothstep(0.9, 1.1, y))
        C = C * (1 - top[:, None]) + np.array((0.034, 0.022, 0.014)) * top[:, None]
        face = Wb['head'] * smoothstep(1.25, 1.45, y)
        C = C * (1 - face[:, None]) + np.array((0.055, 0.038, 0.026)) * face[:, None]
        nose = Wb['head'] * smoothstep(1.53, 1.60, y) * smoothstep(1.32, 1.40, z)
        C = C * (1 - 0.7 * nose[:, None]) + 0.7 * np.array((0.012, 0.010, 0.009)) * nose[:, None]
        # pale greyish-brown stockings on the lower legs
        legw = sum(Wb[b + s] for b in ('radius_', 'mc_', 'fhoof_', 'tibia_', 'mt_', 'hhoof_') for s in 'LR')
        sock = np.clip(legw, 0, 1) * smoothstep(0.82, 0.52, z)
        C = C * (1 - sock[:, None]) + (np.array((0.20, 0.17, 0.135)) * (1 + 0.15 * n)[:, None]) * sock[:, None]
        hoof = smoothstep(0.115, 0.085, z) * np.clip(legw, 0, 1)
        C = C * (1 - hoof[:, None]) + np.array((0.022, 0.021, 0.02)) * hoof[:, None]
        # cow's pale vulval patch under the tail
        vp = np.exp(-((y + 1.03) ** 2 + (z - 1.44) ** 2 * 0.5 + x ** 2) / 0.004)
        C = C * (1 - vp[:, None]) + np.array((0.30, 0.28, 0.25)) * vp[:, None]
        return C

    walk = dict(name='4-beat lateral walk', frames=34, stride=1.60, duty=0.64,
                offsets=dict(HL=0.0, FL=0.25, HR=0.5, FR=0.75),
                center=dict(F=0.02, H=0.02), lift=dict(F=0.20, H=0.16), flex=dict(F=80, H=-22),
                flex_stance=dict(F=0, H=0), scap=9, dtheta_push=28, dtheta_swing=55,
                bob=0.018, bob_ph=0.0, drop=0.045, surge=0.01, pitch=0.8, roll=0.8, nod=2.5, neck_pitch=0, ear=0, tail_sway=5)
    run = dict(name='trot', frames=18, stride=2.60, duty=0.40,
               offsets=dict(HL=0.0, FR=0.0, HR=0.5, FL=0.5),
               center=dict(F=-0.02, H=0.0), lift=dict(F=0.30, H=0.22), flex=dict(F=105, H=-30),
               flex_stance=dict(F=0, H=0), scap=14, dtheta_push=35, dtheta_swing=75,
               bob=0.045, bob_ph=4 * math.pi * 0.2, drop=0.075, surge=0.0, pitch=1.2, roll=0.0, nod=3,
               neck_pitch=6, head_pitch=4, ear=-12, tail_sway=3, tail_up=10)

    def graze(rig, ung, quad_pose, head_reach):
        # browsing at about shoulder height and above: neck raised, head reaching for twigs
        def base(a):
            return {'neck1': (qx(28 * a), None, None), 'neck2': (qx(14 * a), None, None),
                    'head': (qx(40 * a), None, None)}
        a0 = head_reach(rig, ung, base, 2.12)

        def fn(t, ph):
            reach = bump(ph, 0.16, 0.14)
            pull = bump(ph, 0.36, 0.08)
            chew_env = smoothstep(0.42, 0.5, ph) * (1 - smoothstep(0.9, 0.99, ph))
            chew = chew_env * math.sin(2 * math.pi * 9 * ph)
            d = {
                'hips': (qx(0.8 * reach), (0, 0.0, 0.01 * reach), None),
                'neck1': (qx(28 * a0 + 4 * reach - 3 * pull), None, None),
                'neck2': (qx(14 * a0 + 3 * reach) @ qz(3 * math.sin(2 * math.pi * ph)), None, None),
                'head': (qx(40 * a0 + 6 * reach - 16 * pull + 2.0 * chew), None, None),
                'ear_L': (qx(-10 * reach + 8 * bump(ph, 0.7, 0.06)), None, None),
                'ear_R': (qx(-10 * reach) @ qy(-15 * bump(ph, 0.55, 0.08)), None, None),
                'tail': (qz(15 * bump(ph, 0.8, 0.06) * math.sin(8 * math.pi * ph)), None, None),
                'belly': (Quaternion(), None, 1.0 + 0.02 * (0.5 - 0.5 * math.cos(2 * math.pi * ph))),
            }
            feet = {l: {'scap': -2 * reach} for l in ('FL', 'FR')}
            return quad_pose(rig, ung, d, feet)[0]
        return fn

    return dict(name='moose', skel=sk, prims=pr, h=0.012, tris=7000, extra_tris=170, tau=0.035, sigma=0.10,
                color=color, rough=0.9,
                eyes=[(1.215, 1.80, 0.021, 'head', (8, 6))],
                anim=dict(idle_frames=120, graze_frames=120, breath=0.03, walk=walk, run=run),
                graze=graze)



# --------------------------------------------------------------------------
# CARIBOU (adult cow, Rangifer tarandus granti, winter coat, antlered)
# --------------------------------------------------------------------------
CHY, CHZ = 0.10, 0.03      # caribou head placement relative to the first draft (longer neck)


def caribou_antlers(bm):
    """Cow antlers: short, slender, irregular, a few tines. Slightly different left and right."""
    out = []
    for sx in (-1, 1):
        j = 0.012 if sx > 0 else -0.01        # irregularity
        beam = [(0.045, 0.655, 1.125), (0.075, 0.61, 1.21), (0.11, 0.56, 1.29), (0.135 + j, 0.53, 1.37),
                (0.145 + j, 0.54, 1.44), (0.135, 0.58, 1.50 + j), (0.11, 0.635, 1.53 + j)]
        tines = [
            ([(0.06, 0.64, 1.17), (0.055, 0.70, 1.215), (0.05 - j, 0.745, 1.225 + j)], 0.010),   # brow tine
            ([(0.135 + j, 0.535, 1.36), (0.16, 0.48, 1.39 + j), (0.17, 0.45, 1.42 + 2 * j)], 0.008),  # rear tine
            ([(0.145 + j, 0.55, 1.46), (0.18, 0.585, 1.50), (0.19, 0.61, 1.54)], 0.0075),          # top fork
        ]
        if sx > 0:
            tines.append(([(0.095, 0.58, 1.26), (0.125, 0.60, 1.28), (0.145, 0.63, 1.285)], 0.007))  # extra snag
        groups = [([Vector((sx * p[0], p[1] + CHY, p[2] + CHZ)) for p in beam],
                   [0.017 - 0.011 * i / (len(beam) - 1) for i in range(len(beam))])]
        for pts, r in tines:
            pts = [Vector((sx * p[0], p[1] + CHY, p[2] + CHZ)) for p in pts]
            groups.append((pts, [r, r * 0.65, r * 0.35]))
        for pts, radii in groups:
            faces = tube_bm(bm, pts, radii, n=6)
            vs = {v for f in faces for v in f.verts}
            for v in vs:
                tip = clamp((v.co.z - 1.15 - CHZ) / 0.4, 0, 1)
                c = Vector((0.10, 0.075, 0.05)).lerp(Vector((0.42, 0.38, 0.32)), tip ** 1.5)
                out.append((v, 'head', tuple(c)))
    return out


def caribou_spec():
    sk = Skel()
    sk.add('root', (0, 0, 0), (0, 0.3, 0), deform=False)
    sk.add('hips', (0, -0.05, 0.88), (0, -0.50, 0.86), 'root')
    sk.add('chest', (0, -0.05, 0.88), (0, 0.33, 0.92), 'hips')
    sk.add('belly', (0, -0.04, 0.80), (0, -0.04, 0.63), 'hips')
    sk.add('tail', (0, -0.57, 0.91), (0, -0.66, 0.83), 'hips')
    H = lambda x, y, z: (x, y + CHY, z + CHZ)        # head parts, placed relative to the rest head
    sk.add('neck1', (0, 0.36, 0.90), (0, 0.56, 1.01), 'chest')
    sk.add('neck2', None, H(0, 0.665, 1.09), 'neck1', connect=True)
    sk.add('head', None, H(0, 0.965, 0.885), 'neck2', connect=True)
    for s, sx in (('L', -1), ('R', 1)):
        sk.add('ear_' + s, H(sx * 0.05, 0.655, 1.12), H(sx * 0.14, 0.64, 1.165), 'head')
    for s, sx in (('L', -1), ('R', 1)):
        sk.add('scap_' + s, (sx * 0.08, 0.22, 1.00), (sx * 0.11, 0.40, 0.76), 'chest')
        sk.add('humerus_' + s, None, (sx * 0.11, 0.27, 0.58), 'scap_' + s, True)
        sk.add('radius_' + s, None, (sx * 0.10, 0.30, 0.32), 'humerus_' + s, True)
        sk.add('mc_' + s, None, (sx * 0.10, 0.31, 0.10), 'radius_' + s, True)
        sk.add('fhoof_' + s, None, (sx * 0.10, 0.39, 0.012), 'mc_' + s, True)
        sk.add('pelvis_' + s, (sx * 0.07, -0.31, 0.93), (sx * 0.11, -0.385, 0.78), 'hips')
        sk.add('femur_' + s, None, (sx * 0.12, -0.27, 0.57), 'pelvis_' + s, True)
        sk.add('tibia_' + s, None, (sx * 0.10, -0.47, 0.38), 'femur_' + s, True)
        sk.add('mt_' + s, None, (sx * 0.10, -0.43, 0.10), 'tibia_' + s, True)
        sk.add('hhoof_' + s, None, (sx * 0.10, -0.355, 0.012), 'mt_' + s, True)

    J = lambda n: tuple(sk.tail(n))
    pr = [
        ell(['hips', 'chest', 'belly'], (0, -0.04, 0.80), (0.21, 0.45, 0.21), k=0.0),
        ell(['chest'], (0, 0.19, 0.80), (0.185, 0.28, 0.245), k=0.08),
        ell(['chest'], (0, 0.14, 0.95), (0.10, 0.27, 0.12), k=0.08),                       # withers
        ell(['hips'], (0, -0.32, 0.86), (0.18, 0.22, 0.165), rot=(8, 0, 0), k=0.08),       # croup
        ell(['hips'], (0, -0.47, 0.83), (0.15, 0.13, 0.15), k=0.06),                        # rump
        ell(['hips', 'belly'], (0, 0.0, 0.72), (0.18, 0.32, 0.13), k=0.08),                 # belly
        cone(['neck1', 'neck2'], (0, 0.34, 0.86), H(0, 0.65, 1.045), 0.15, 0.085, k=0.07, sx=0.8),
        cone(['neck1', 'neck2'], (0, 0.26, 0.98), H(0, 0.64, 1.10), 0.08, 0.07, k=0.06, sx=0.9),
        ell(['neck1', 'neck2'], (0, 0.57, 0.87), (0.072, 0.17, 0.10), rot=(-30, 0, 0), k=0.05, w=0.6),   # mane
        ell(['neck1'], (0, 0.45, 0.78), (0.085, 0.12, 0.12), rot=(-20, 0, 0), k=0.05, w=0.6),           # mane
        ell(['head'], H(0, 0.705, 1.075), (0.072, 0.09, 0.075), k=0.04),                     # cranium
        cone(['head'], H(0, 0.73, 1.04), H(0, 0.92, 0.905), 0.068, 0.056, k=0.035, sx=0.88),  # face
        ell(['head'], H(0, 0.93, 0.885), (0.058, 0.058, 0.052), rot=(-40, 0, 0), k=0.03),   # broad muzzle
        cone(['head'], H(0, 0.71, 0.99), H(0, 0.89, 0.855), 0.05, 0.03, k=0.03, sx=0.9),     # jaw
        cone('tail', (0, -0.57, 0.92), (0, -0.645, 0.84), 0.042, 0.03, k=0.03),
    ]
    for s, sx in (('L', -1), ('R', 1)):
        pr += [
            ell('ear_' + s, H(sx * 0.10, 0.645, 1.15), (0.03, 0.014, 0.056), rot=(-10, sx * 55, sx * -20), k=0.012),
            cone('humerus_' + s, J('scap_' + s), J('humerus_' + s), 0.10, 0.08, k=0.05, sx=0.75),
            ell(['humerus_' + s, 'radius_' + s], (sx * 0.11, 0.245, 0.585), (0.045, 0.06, 0.06), k=0.03),
            cone('radius_' + s, J('humerus_' + s), J('radius_' + s), 0.058, 0.032, k=0.02, sx=0.8),
            cone(['radius_' + s, 'mc_' + s], J('radius_' + s), J('radius_' + s), 0.035, 0.034, k=0.015, sx=0.85),
            cone('mc_' + s, J('radius_' + s), J('mc_' + s), 0.029, 0.027, k=0.015, sx=0.85),
            cone(['mc_' + s, 'fhoof_' + s], J('mc_' + s), J('mc_' + s), 0.031, 0.03, k=0.015),
            ell('fhoof_' + s, (sx * 0.10, 0.285, 0.045), (0.022, 0.03, 0.022), rot=(30, 0, 0), k=0.01),   # dewclaws
            cone('fhoof_' + s, J('mc_' + s), (sx * 0.10, 0.355, 0.04), 0.03, 0.036, k=0.015),
            ell('fhoof_' + s, (sx * 0.10, 0.35, 0.03), (0.05, 0.055, 0.034), rot=(-8, 0, 0), k=0.015),
            cone('femur_' + s, J('pelvis_' + s), J('femur_' + s), 0.13, 0.085, k=0.06, sx=0.72),
            cone('tibia_' + s, J('femur_' + s), J('tibia_' + s), 0.08, 0.032, k=0.03, sx=0.62),
            ell(['tibia_' + s, 'mt_' + s], (sx * 0.10, -0.50, 0.40), (0.022, 0.03, 0.03), k=0.02),
            cone('mt_' + s, J('tibia_' + s), J('mt_' + s), 0.029, 0.027, k=0.015, sx=0.85),
            cone(['mt_' + s, 'hhoof_' + s], J('mt_' + s), J('mt_' + s), 0.031, 0.03, k=0.015),
            ell('hhoof_' + s, (sx * 0.10, -0.455, 0.045), (0.022, 0.03, 0.022), rot=(30, 0, 0), k=0.01),
            cone('hhoof_' + s, J('mt_' + s), (sx * 0.10, -0.39, 0.04), 0.03, 0.036, k=0.015),
            ell('hhoof_' + s, (sx * 0.10, -0.395, 0.03), (0.048, 0.053, 0.034), rot=(-8, 0, 0), k=0.015),
        ]

    def color(P, Wb):
        x, y, z = P[:, 0], P[:, 1], P[:, 2]
        n = noise3(P, 9.0)
        mix = lambda C, col, f: C * (1 - f[:, None]) + np.array(col) * f[:, None]
        C = np.tile(np.array((0.085, 0.060, 0.040)), (len(P), 1)) * (1 + 0.22 * n)[:, None]
        neck = np.clip(Wb['neck1'] + Wb['neck2'], 0, 1)
        legw = np.clip(sum(Wb[b + s] for b in ('radius_', 'mc_', 'fhoof_', 'tibia_', 'mt_', 'hhoof_', 'humerus_', 'femur_')
                           for s in 'LR'), 0, 1)
        # creamy neck, whiter hanging mane underneath
        C = mix(C, (0.50, 0.46, 0.38), smoothstep(0.3, 0.8, neck) * (1 - 0.5 * smoothstep(0.95, 1.12, z)))
        mane = smoothstep(0.3, 0.8, neck) * smoothstep(0.95, 0.80, z) * smoothstep(0.30, 0.42, y)
        C = mix(C, (0.68, 0.64, 0.56), mane)
        chest_front = smoothstep(0.36, 0.46, y) * smoothstep(0.95, 0.75, z) * (1 - legw)
        C = mix(C, (0.55, 0.51, 0.44), chest_front)
        # white belly and rump patch, white tail
        belly = smoothstep(0.70, 0.64, z) * (1 - legw) * smoothstep(0.42, 0.30, y)
        C = mix(C, (0.66, 0.64, 0.58), belly)
        rump = smoothstep(-0.44, -0.54, y) * smoothstep(0.98, 0.90, z) * (1 - 0.6 * legw)
        C = mix(C, (0.70, 0.68, 0.62), rump)
        C = mix(C, (0.72, 0.70, 0.64), np.clip(Wb['tail'], 0, 1))
        # head: darker grey-brown, paler muzzle, dark nose
        head = np.clip(Wb['head'], 0, 1)
        C = mix(C, (0.055, 0.042, 0.032), head * smoothstep(0.66 + CHY, 0.74 + CHY, y))
        C = mix(C, (0.30, 0.28, 0.24), head * smoothstep(0.87 + CHY, 0.92 + CHY, y))
        C = mix(C, (0.02, 0.018, 0.016), head * smoothstep(0.945 + CHY, 0.975 + CHY, y) * smoothstep(0.86 + CHZ, 0.9 + CHZ, z))
        # dark legs with white bands above the hooves, black hooves
        C = mix(C, (0.032, 0.024, 0.017), legw * smoothstep(0.62, 0.45, z))
        C = mix(C, (0.62, 0.60, 0.54), legw * smoothstep(0.065, 0.085, z) * smoothstep(0.15, 0.12, z))
        C = mix(C, (0.022, 0.02, 0.018), legw * smoothstep(0.07, 0.055, z))
        return C

    walk = dict(name='4-beat lateral walk', frames=26, stride=1.12, duty=0.62,
                offsets=dict(HL=0.0, FL=0.25, HR=0.5, FR=0.75),
                center=dict(F=0.02, H=0.02), lift=dict(F=0.11, H=0.09), flex=dict(F=80, H=-22),
                flex_stance=dict(F=0, H=0), scap=9, dtheta_push=28, dtheta_swing=55,
                bob=0.012, drop=0.03, surge=0.006, pitch=0.8, roll=0.8, nod=3, neck_pitch=0, ear=0, tail_sway=6)
    run = dict(name='trot', frames=15, stride=1.90, duty=0.38,
               offsets=dict(HL=0.0, FR=0.0, HR=0.5, FL=0.5),
               center=dict(F=0.0, H=0.0), lift=dict(F=0.18, H=0.13), flex=dict(F=110, H=-30),
               flex_stance=dict(F=0, H=0), scap=14, dtheta_push=35, dtheta_swing=75,
               bob=0.03, bob_ph=4 * math.pi * 0.19, drop=0.05, surge=0.0, pitch=1.2, roll=0.0, nod=3,
               neck_pitch=4, head_pitch=6, ear=-10, tail_sway=3, tail_up=25)

    def graze(rig, ung, quad_pose, head_reach):
        # head down to the snow, nosing and nibbling; two pawing strokes with the right foreleg (cratering)
        def base(a):
            return {'chest': (qx(-6 * a), None, None), 'neck1': (qx(-84 * a), None, None),
                    'neck2': (qx(-5 * a), None, None), 'head': (qx(25 * a), None, None),
                    'hips': (Quaternion(), (0, 0, -0.02 * a), None)}
        a0 = head_reach(rig, ung, base, 0.08, 0.0, 1.3)
        print(f'[caribou] graze head blend {a0:.3f}')

        def fn(t, ph):
            d = base(a0)
            sweep = math.sin(2 * math.pi * ph)
            nib = math.sin(2 * math.pi * 10 * ph) * smoothstep(0.0, 0.06, ph) * (1 - smoothstep(0.94, 1.0, ph))
            paw = bump(ph, 0.56, 0.08) + bump(ph, 0.76, 0.08)
            d['neck1'] = (qx(-84 * a0 + 4 * paw) @ qz(4 * sweep), None, None)
            d['neck2'] = (qx(-5 * a0) @ qz(5 * sweep), None, None)
            d['head'] = (qx(25 * a0 + 2.5 * nib - 6 * paw), None, None)
            d['ear_L'] = (qx(8 * bump(ph, 0.3, 0.05)), None, None)
            d['ear_R'] = (qx(-14 * bump(ph, 0.85, 0.05)) @ qy(10 * bump(ph, 0.86, 0.05)), None, None)
            d['tail'] = (qz(18 * bump(ph, 0.1, 0.06) * math.sin(8 * math.pi * ph)), None, None)
            d['belly'] = (Quaternion(), None, 1.0 + 0.02 * (0.5 - 0.5 * math.cos(2 * math.pi * ph)))
            feet = {}
            for c in (0.56, 0.76):
                dd = (ph - c + 0.5) % 1.0 - 0.5
                if abs(dd) < 0.08:
                    s2 = (dd + 0.08) / 0.16
                    feet['FR'] = dict(dy=0.13 * math.sin(math.pi * s2), dz=0.07 * max(0.0, math.sin(2 * math.pi * s2)),
                                      dtheta=25 * math.sin(math.pi * s2), flex=55 * max(0.0, math.sin(2 * math.pi * s2)))
            return quad_pose(rig, ung, d, feet)[0]
        return fn

    return dict(name='caribou', skel=sk, prims=pr, h=0.008, tris=6000, extra_tris=450, tau=0.025, sigma=0.07,
                color=color, rough=0.9, extras=caribou_antlers,
                eyes=[(0.775 + CHY, 1.065 + CHZ, 0.016, 'head', (8, 6))],
                anim=dict(idle_frames=120, graze_frames=120, breath=0.03, walk=walk, run=run),
                graze=graze)


# --------------------------------------------------------------------------
# SNOWSHOE HARE (Lepus americanus, white winter pelage, dark ear tips), sitting hunched as rest pose
# --------------------------------------------------------------------------
HARE_EAR = dict(c=(0.022, 0.048, 0.238), r=(0.012, 0.021, 0.04), rot=(-24, 14, -8))


def hare_ear_axis(sx):
    e = Euler([HARE_EAR['rot'][0] * D2R, sx * HARE_EAR['rot'][1] * D2R, sx * HARE_EAR['rot'][2] * D2R], 'XYZ')
    ax = e.to_matrix() @ Vector((0, 0, 1))
    c = Vector((sx * HARE_EAR['c'][0], HARE_EAR['c'][1], HARE_EAR['c'][2]))
    return c - ax * HARE_EAR['r'][2] * 0.85, c + ax * HARE_EAR['r'][2]


class Limb2:
    """anchor (rigid on its parent) -> upper -> lower -> end bone; end bone pitch below horizontal given."""

    def __init__(self, rig, chain):
        self.rig, self.chain = rig, chain
        sk = rig.skel
        J = [sk.head(chain[0])] + [sk.tail(b) for b in chain]
        self.J, self.yz = J, [(j.y, j.z) for j in J]
        self.L2 = [math.dist(self.yz[i], self.yz[i + 1]) for i in range(4)]
        W, T = self.yz[3], self.yz[4]
        self.beta0 = math.atan2(W[1] - T[1], T[0] - W[0])
        A, M = self.yz[1], self.yz[2]
        self.bend = math.copysign(1, cross2((W[0] - A[0], W[1] - A[1]), (M[0] - A[0], M[1] - A[1])))
        self.err = 0.0

    def solve(self, posed, dy=0.0, dz=0.0, dbeta=0.0, stance=True):
        rig, ch, L2 = self.rig, self.chain, self.L2
        M0 = rig.m0(ch[0], posed)
        head = M0.translation.copy()
        R = M0.to_3x3() @ rig.rest[ch[0]].to_3x3().inverted()
        top = head + R @ (self.J[1] - self.J[0])
        dx = top.x - self.J[1].x
        A = (top.y, top.z)
        T = (self.yz[4][0] + dy, self.yz[4][1] + dz)
        b = self.beta0 + dbeta * D2R
        W = (T[0] - L2[3] * math.cos(b), T[1] + L2[3] * math.sin(b))
        dv = (W[0] - A[0], W[1] - A[1])
        d = math.hypot(*dv)
        a1, a2 = L2[1], L2[2]
        if stance and d > a1 + a2 - 1e-4:          # only planted feet matter; swing feet may fall short
            self.err = max(self.err, d - (a1 + a2))
        dc = clamp(d, abs(a1 - a2) + 1e-4, a1 + a2 - 1e-4)
        u = (dv[0] / d, dv[1] / d)
        al = math.acos(clamp((a1 * a1 + dc * dc - a2 * a2) / (2 * a1 * dc), -1, 1))
        v = rot2(u, self.bend * al)
        Mj = (A[0] + a1 * v[0], A[1] + a1 * v[1])
        mw = (W[0] - Mj[0], W[1] - Mj[1])
        n = math.hypot(*mw)
        W2 = (Mj[0] + a2 * mw[0] / n, Mj[1] + a2 * mw[1] / n)
        T2 = (W2[0] + L2[3] * math.cos(b), W2[1] - L2[3] * math.sin(b))
        pts = [head] + [Vector((self.J[i + 1].x + dx, p[0], p[1])) for i, p in enumerate([A, Mj, W2, T2])]
        out = {}
        for i, bn in enumerate(ch):
            B = rig.basis_from_points(bn, posed, pts[i], pts[i + 1])
            out[bn] = B
            posed[bn] = rig.m0(bn, posed) @ B
        return out


def periodic_spline(keys, ph):
    """Catmull-Rom through (phase, value) keys on a closed loop [0, 1)."""
    ks = sorted(keys)
    n = len(ks)
    ph = ph % 1.0
    i = max(j for j in range(n) if ks[j][0] <= ph) if ph >= ks[0][0] else n - 1
    p0, p1, p2, p3 = (ks[(i - 1) % n], ks[i], ks[(i + 1) % n], ks[(i + 2) % n])
    t0 = p1[0]
    t1 = p2[0] if p2[0] > t0 else p2[0] + 1
    pp = ph if ph >= t0 else ph + 1
    u = (pp - t0) / (t1 - t0)
    v0, v1, v2, v3 = p0[1], p1[1], p2[1], p3[1]
    return 0.5 * ((2 * v1) + (-v0 + v2) * u + (2 * v0 - 5 * v1 + 4 * v2 - v3) * u * u + (-v0 + 3 * v1 - 3 * v2 + v3) * u ** 3)


def hare_spec():
    sk = Skel()
    sk.add('root', (0, 0, 0), (0, 0.08, 0), deform=False)
    sk.add('hips', (0, -0.02, 0.11), (0, -0.10, 0.065), 'root')
    sk.add('chest', (0, -0.02, 0.11), (0, 0.05, 0.155), 'hips')
    sk.add('belly', (0, -0.02, 0.095), (0, -0.02, 0.04), 'hips')
    sk.add('tail', (0, -0.115, 0.065), (0, -0.14, 0.075), 'hips')
    sk.add('neck', (0, 0.05, 0.155), (0, 0.075, 0.178), 'chest')
    sk.add('head', None, (0, 0.142, 0.152), 'neck', connect=True)
    for s, sx in (('L', -1), ('R', 1)):
        b, t = hare_ear_axis(sx)
        sk.add('ear_' + s, b, t, 'head')
    for s, sx in (('L', -1), ('R', 1)):
        sk.add('scap_' + s, (sx * 0.02, 0.015, 0.15), (sx * 0.03, 0.045, 0.105), 'chest')
        sk.add('humerus_' + s, None, (sx * 0.03, 0.036, 0.065), 'scap_' + s, True)
        sk.add('radius_' + s, None, (sx * 0.026, 0.076, 0.02), 'humerus_' + s, True)
        sk.add('paw_' + s, None, (sx * 0.025, 0.102, 0.006), 'radius_' + s, True)
        sk.add('pelvis_' + s, (sx * 0.03, -0.06, 0.10), (sx * 0.042, -0.075, 0.075), 'hips')
        sk.add('femur_' + s, None, (sx * 0.05, 0.0, 0.06), 'pelvis_' + s, True)
        sk.add('tibia_' + s, None, (sx * 0.048, -0.095, 0.018), 'femur_' + s, True)
        sk.add('foot_' + s, None, (sx * 0.045, 0.045, 0.006), 'tibia_' + s, True)

    J = lambda n: tuple(sk.tail(n))
    pr = [
        ell(['hips', 'chest', 'belly'], (0, -0.035, 0.103), (0.064, 0.098, 0.078), rot=(25, 0, 0), k=0.0),
        ell(['hips'], (0, -0.09, 0.083), (0.055, 0.05, 0.055), k=0.03),                      # rump
        ell(['chest'], (0, 0.03, 0.128), (0.05, 0.05, 0.055), k=0.03),
        ell(['chest', 'neck'], (0, 0.055, 0.155), (0.038, 0.04, 0.04), k=0.03),
        ell(['head'], (0, 0.09, 0.172), (0.033, 0.045, 0.036), rot=(-20, 0, 0), k=0.02),
        ell(['head'], (0, 0.09, 0.163), (0.037, 0.03, 0.03), k=0.02),                        # cheeks
        ell(['head'], (0, 0.124, 0.157), (0.022, 0.026, 0.023), rot=(-25, 0, 0), k=0.015),  # muzzle
        ell('tail', (0, -0.128, 0.07), (0.018, 0.02, 0.02), k=0.015),
    ]
    for s, sx in (('L', -1), ('R', 1)):
        pr += [
            ell('ear_' + s, (sx * HARE_EAR['c'][0], HARE_EAR['c'][1], HARE_EAR['c'][2]), HARE_EAR['r'],
                rot=(HARE_EAR['rot'][0], sx * HARE_EAR['rot'][1], sx * HARE_EAR['rot'][2]), k=0.008),
            ell(['femur_' + s, 'hips'], (sx * 0.04, -0.05, 0.081), (0.032, 0.062, 0.046), rot=(10, 0, 0), k=0.02),  # haunch
            cone('tibia_' + s, J('femur_' + s), J('tibia_' + s), 0.018, 0.011, k=0.008),
            cone('foot_' + s, J('tibia_' + s), J('foot_' + s), 0.013, 0.010, k=0.006, sx=1.4),
            ell('foot_' + s, (sx * 0.052, -0.025, 0.0115), (0.022, 0.068, 0.0115), rot=(-4, 0, 0), k=0.006),  # snowshoe
            cone('humerus_' + s, J('scap_' + s), J('humerus_' + s), 0.02, 0.015, k=0.015),
            cone('radius_' + s, J('humerus_' + s), J('radius_' + s), 0.013, 0.01, k=0.01),
            ell('paw_' + s, (sx * 0.025, 0.092, 0.01), (0.012, 0.02, 0.01), rot=(-15, 0, 0), k=0.004),
        ]

    def color(P, Wb):
        x, y, z = P[:, 0], P[:, 1], P[:, 2]
        n = noise3(P, 40.0)
        mix = lambda C, col, f: C * (1 - f[:, None]) + np.array(col) * f[:, None]
        C = np.tile(np.array((0.80, 0.80, 0.78)), (len(P), 1)) * (1 + 0.05 * n)[:, None]
        for s, sx in (('L', -1), ('R', 1)):
            b, t = hare_ear_axis(sx)
            u = (t - b)
            L = u.length
            u = np.array(u.normalized())
            tt = ((P - np.array(b)) @ u) / L
            ear = np.clip(Wb['ear_' + s], 0, 1)
            C = mix(C, (0.025, 0.02, 0.017), ear * smoothstep(0.80, 0.88, tt))
            C = mix(C, (0.55, 0.52, 0.50), ear * smoothstep(0.62, 0.78, tt) * (1 - smoothstep(0.80, 0.88, tt)) * 0.6)
        head = np.clip(Wb['head'], 0, 1)
        nose = np.exp(-((y - 0.148) ** 2 + (z - 0.156) ** 2 + x ** 2) / 0.00006) * head
        C = mix(C, (0.30, 0.22, 0.21), nose)
        feet = np.clip(sum(Wb['foot_' + s] + Wb['paw_' + s] for s in 'LR'), 0, 1)
        C = mix(C, (0.66, 0.62, 0.52), feet * smoothstep(0.008, 0.002, z))
        return C

    return dict(name='hare', skel=sk, prims=pr, h=0.0035, tris=1500, extra_tris=90, tau=0.0025, sigma=0.02,
                color=color, rough=0.95, eyes=[(0.098, 0.18, 0.0085, 'head', (6, 4))],
                hop=dict(frames=12, stride=0.80), idle_frames=120, make_anims=make_hare_anims,
                shots=[('idle', 0, 'side'), ('idle', 0, 'q34'), ('hop', 3, 'side'), ('hop', 6, 'side'),
                       ('hop', 10, 'side'), ('idle', 0, 'head')])


def make_hare_anims(arm, spec):
    rig = Rig(arm, spec['skel'])
    limbs = {}
    for s in 'LR':
        limbs['F' + s] = Limb2(rig, ['scap_' + s, 'humerus_' + s, 'radius_' + s, 'paw_' + s])
        limbs['H' + s] = Limb2(rig, ['pelvis_' + s, 'femur_' + s, 'tibia_' + s, 'foot_' + s])
    first = {l.chain[0]: k for k, l in limbs.items()}

    def pose(deltas, feet):
        posed, basis = {}, {}
        done = set()
        for n in rig.order:
            if n in done:
                continue
            if n in first:
                k = first[n]
                out = limbs[k].solve(posed, **feet.get(k, {}))
                basis.update(out)
                done.update(out)
                continue
            q, off, sc = deltas.get(n, (Quaternion(), None, None))
            B = rig.delta_basis(n, q, off, sc)
            basis[n] = B
            posed[n] = rig.m0(n, posed) @ B
        return basis

    def idle(t, ph):
        br = 0.5 - 0.5 * math.sin(2 * math.pi * 3 * ph) ** 2
        tw = sum(bump(ph, c, 0.035) for c in (0.12, 0.2, 0.55, 0.62, 0.85)) * math.sin(2 * math.pi * 20 * ph)
        d = {
            'belly': (Quaternion(), None, 1.0 + 0.04 * br),
            'chest': (qx(0.8 * br), None, None),
            'neck': (qz(10 * math.sin(2 * math.pi * ph)) @ qx(2 * math.sin(4 * math.pi * ph + 0.5)), None, None),
            'head': (qx(1.6 * tw) @ qz(4 * math.sin(2 * math.pi * ph + 1.0)), None, None),
            'ear_L': (qx(-25 * bump(ph, 0.33, 0.04)) @ qz(15 * bump(ph, 0.7, 0.1)), None, None),
            'ear_R': (qx(-20 * bump(ph, 0.47, 0.04)) @ qz(-15 * bump(ph, 0.72, 0.1)), None, None),
        }
        return pose(d, {})

    hop = spec['hop']
    T = hop['frames'] / FPS
    V = hop['stride'] / T

    def foot_path(ph, c0, dur, land_dy, lift, beta_push, beta_swing, beta_land=0.0):
        p = (ph - c0) % 1.0
        slide = V * dur * T
        if p < dur:
            s = p / dur
            return dict(dy=land_dy - slide * s, dz=0.0, dbeta=beta_land + beta_push * smoothstep(0.35, 1.0, s), stance=True)
        s = (p - dur) / (1 - dur)
        e = s - math.sin(2 * math.pi * s) / (2 * math.pi)
        return dict(dy=land_dy - slide + slide * e, dz=lift * math.sin(math.pi * s) ** 0.8,
                    dbeta=beta_land + beta_push * (1 - s) ** 2 + beta_swing * math.sin(math.pi * s), stance=False)

    K = lambda *kv: list(kv)
    hip_z = K((0.0, 0.0), (0.15, 0.03), (0.28, 0.065), (0.40, 0.085), (0.52, 0.06), (0.64, 0.04), (0.78, 0.045), (0.9, 0.025))
    hip_y = K((0.0, 0.01), (0.2, 0.0), (0.4, -0.02), (0.6, -0.01), (0.8, 0.02), (0.9, 0.025))
    # spine: hips rotation (negative lifts the rump / lowers the front), chest rotation relative to hips;
    # the sitting bind pose has the chest 33 deg nose-up and the rump 29 deg down
    hip_p = K((0.0, 0), (0.14, -8), (0.28, -19), (0.40, -22), (0.52, -25), (0.64, -15), (0.78, -2), (0.9, 6))
    chest_p = K((0.0, -8), (0.14, -12), (0.28, -4), (0.40, -10), (0.52, -20), (0.64, -22), (0.78, -20), (0.9, -18))
    ear_p = K((0.0, -5), (0.2, -25), (0.4, -45), (0.6, -30), (0.8, -12))

    def hopf(t, ph):
        hp, cp = periodic_spline(hip_p, ph), periodic_spline(chest_p, ph)
        d = {
            'hips': (qx(hp), (0, periodic_spline(hip_y, ph), periodic_spline(hip_z, ph)), None),
            'chest': (qx(cp), None, None),
            'neck': (qx(-0.45 * (hp + cp)), None, None),
            'head': (qx(-0.3 * (hp + cp)), None, None),
            'ear_L': (qx(periodic_spline(ear_p, ph)), None, None),
            'ear_R': (qx(periodic_spline(ear_p, ph - 0.03)), None, None),
            'tail': (qx(20 * math.sin(2 * math.pi * ph)), None, None),
            'belly': (Quaternion(), None, 1.0),
        }
        feet = {
            'HL': foot_path(ph, 0.0, 0.28, -0.05, 0.05, 110, 20),
            'HR': foot_path(ph, 0.015, 0.28, -0.05, 0.05, 110, 20),
            'FL': foot_path(ph, 0.48, 0.18, 0.012, 0.045, 60, 50),
            'FR': foot_path(ph, 0.53, 0.18, 0.012, 0.045, 60, 50),
        }
        return pose(d, feet)

    info = {}
    bake_action(arm, 'idle', spec['idle_frames'], idle, loc_bones=('hips',), scale_bones=('belly',))
    info['idle'] = dict(duration=spec['idle_frames'] / FPS)
    for l in limbs.values():
        l.err = 0
    bake_action(arm, 'hop', hop['frames'], hopf, loc_bones=('hips',), scale_bones=('belly',))
    print('[hare] hop: max IK overreach ' + ', '.join(f'{k} {l.err * 100:.1f} cm' for k, l in limbs.items()))
    info['hop'] = dict(duration=round(T, 4), stride=hop['stride'], speed=round(V, 3), gait='bounding hop')
    return info

# --------------------------------------------------------------------------
# GRIZZLY (adult interior-Alaska brown bear, Ursus arctos horribilis)
# --------------------------------------------------------------------------
# The ungulate bone names and IK are kept (scap/humerus/radius/mc/fhoof, pelvis/femur/tibia/mt/hhoof):
# on the bear the "mc" is the short, almost flat front paw (wrist -> ball of the paw), "fhoof" the toes,
# the hind "mt" runs from the ankle (just above the heel) to the ball of the foot and "hhoof" is the toes,
# so the long flat soles read as plantigrade. Thick fur volume hides the joints.
GRIZ_FX, GRIZ_HX = 0.18, 0.18     # leg spacing (half track width) fore and hind
GRIZ_FCLAW = ((-0.060, 0.010), (-0.031, 0.004), (0.0, 0.0), (0.031, 0.004), (0.058, 0.011))   # (dx, set-back)


def grizzly_claws(bm):
    """Five long pale curved claws per front paw, five short dark ones per hind foot (rigid to the toes)."""
    out = []
    for sx in (-1, 1):
        for dx, back in GRIZ_FCLAW:
            x = sx * (GRIZ_FX + dx)
            y0 = 0.612 - back
            pts = [(x, y0, 0.044), (x + sx * dx * 0.08, y0 + 0.05, 0.040), (x + sx * dx * 0.12, y0 + 0.085, 0.024),
                   (x + sx * dx * 0.14, y0 + 0.102, 0.006)]
            faces = tube_bm(bm, pts, [0.0105, 0.0085, 0.005], n=5)
            for v in {v for f in faces for v in f.verts}:
                t = clamp((v.co.y - y0) / 0.1, 0, 1)
                c = Vector((0.16, 0.13, 0.09)).lerp(Vector((0.42, 0.37, 0.28)), t)
                out.append((v, 'fhoof_' + ('L' if sx < 0 else 'R'), tuple(c)))
        for dx, back in GRIZ_FCLAW:
            x = sx * (GRIZ_HX + dx * 0.95)
            y0 = -0.312 - back
            pts = [(x, y0, 0.036), (x, y0 + 0.035, 0.026), (x, y0 + 0.052, 0.008)]
            faces = tube_bm(bm, pts, [0.008, 0.005], n=4)
            for v in {v for f in faces for v in f.verts}:
                out.append((v, 'hhoof_' + ('L' if sx < 0 else 'R'), (0.06, 0.05, 0.038)))
    return out


def grizzly_spec():
    sk = Skel()
    sk.add('root', (0, 0, 0), (0, 0.3, 0), deform=False)
    sk.add('hips', (0, -0.05, 0.80), (0, -0.62, 0.80), 'root')
    sk.add('chest', (0, -0.05, 0.80), (0, 0.42, 0.86), 'hips')
    sk.add('belly', (0, -0.05, 0.70), (0, -0.05, 0.48), 'hips')
    sk.add('tail', (0, -0.82, 0.83), (0, -0.89, 0.78), 'hips')
    sk.add('neck1', (0, 0.46, 0.84), (0, 0.64, 0.84), 'chest')
    sk.add('neck2', None, (0, 0.78, 0.82), 'neck1', connect=True)
    sk.add('head', None, (0, 1.12, 0.74), 'neck2', connect=True)
    for s, sx in (('L', -1), ('R', 1)):
        sk.add('ear_' + s, (sx * 0.095, 0.80, 0.92), (sx * 0.14, 0.79, 0.99), 'head')
    FX, HX = GRIZ_FX, GRIZ_HX
    for s, sx in (('L', -1), ('R', 1)):
        sk.add('scap_' + s, (sx * 0.12, 0.36, 1.00), (sx * (FX + 0.005), 0.53, 0.74), 'chest')
        sk.add('humerus_' + s, None, (sx * (FX + 0.005), 0.37, 0.48), 'scap_' + s, True)
        sk.add('radius_' + s, None, (sx * FX, 0.46, 0.13), 'humerus_' + s, True)
        sk.add('mc_' + s, None, (sx * FX, 0.53, 0.045), 'radius_' + s, True)
        sk.add('fhoof_' + s, None, (sx * FX, 0.62, 0.015), 'mc_' + s, True)
        sk.add('pelvis_' + s, (sx * 0.10, -0.42, 0.92), (sx * HX, -0.50, 0.72), 'hips')
        sk.add('femur_' + s, None, (sx * (HX + 0.01), -0.31, 0.45), 'pelvis_' + s, True)
        sk.add('tibia_' + s, None, (sx * HX, -0.56, 0.12), 'femur_' + s, True)
        sk.add('mt_' + s, None, (sx * HX, -0.40, 0.04), 'tibia_' + s, True)
        sk.add('hhoof_' + s, None, (sx * HX, -0.31, 0.015), 'mt_' + s, True)

    J = lambda n: tuple(sk.tail(n))
    pr = [
        # trunk: deep barrel, shoulder hump the highest point of the back, round rump
        ell(['hips', 'chest', 'belly'], (0, -0.05, 0.72), (0.32, 0.66, 0.27), k=0.0),
        ell(['chest'], (0, 0.33, 0.72), (0.30, 0.30, 0.29), k=0.10),
        ell(['chest'], (0, 0.27, 0.965), (0.20, 0.30, 0.16), rot=(-6, 0, 0), k=0.12),            # hump
        ell(['chest', 'neck1'], (0, 0.50, 0.87), (0.18, 0.20, 0.14), rot=(16, 0, 0), k=0.10),
        ell(['hips'], (0, -0.48, 0.78), (0.29, 0.32, 0.20), k=0.10),                              # croup
        ell(['hips'], (0, -0.62, 0.74), (0.25, 0.24, 0.23), k=0.12),                              # rump
        ell(['hips', 'belly'], (0, 0.0, 0.56), (0.27, 0.46, 0.15), k=0.10),                      # shaggy belly
        # neck and head: thick short neck, broad head, dished face
        cone(['neck1', 'neck2'], (0, 0.45, 0.80), (0, 0.76, 0.77), 0.25, 0.165, k=0.10, sx=0.88),
        ell(['neck2', 'head'], (0, 0.76, 0.76), (0.195, 0.11, 0.16), k=0.08),                    # ruff
        ell(['head'], (0, 0.82, 0.84), (0.16, 0.15, 0.135), k=0.05),                              # cranium
        ell(['head'], (0, 0.93, 0.905), (0.12, 0.06, 0.065), k=0.035),                            # brow
        ell(['head'], (0, 0.87, 0.77), (0.18, 0.11, 0.10), k=0.05),                               # cheeks
        cone(['head'], (0, 0.99, 0.77), (0, 1.10, 0.752), 0.062, 0.054, k=0.03, sx=0.95),        # muzzle
        ell(['head'], (0, 1.112, 0.762), (0.045, 0.032, 0.034), k=0.02),                          # nose pad
        cone(['head'], (0, 0.85, 0.71), (0, 1.07, 0.70), 0.065, 0.04, k=0.04),                   # jaw
        cone('tail', (0, -0.82, 0.83), (0, -0.88, 0.785), 0.04, 0.03, k=0.07),
    ]
    for s, sx in (('L', -1), ('R', 1)):
        pr += [
            ell('ear_' + s, (sx * 0.13, 0.79, 0.955), (0.052, 0.026, 0.048), rot=(-15, sx * 25, 0), k=0.02),
            cone('humerus_' + s, J('scap_' + s), J('humerus_' + s), 0.18, 0.14, k=0.07, sx=0.85),
            cone('radius_' + s, J('humerus_' + s), J('radius_' + s), 0.14, 0.095, k=0.05, sx=0.95),
            cone(['radius_' + s, 'mc_' + s], J('radius_' + s), J('radius_' + s), 0.088, 0.087, k=0.03),
            cone('mc_' + s, J('radius_' + s), J('mc_' + s), 0.075, 0.065, k=0.03, sx=1.1),
            ell(['mc_' + s, 'fhoof_' + s], (sx * FX, 0.555, 0.04), (0.085, 0.085, 0.04), rot=(-5, 0, 0), k=0.03),
            ell('fhoof_' + s, (sx * FX, 0.60, 0.035), (0.08, 0.05, 0.035), k=0.02),
            cone('femur_' + s, J('pelvis_' + s), J('femur_' + s), 0.21, 0.15, k=0.09, sx=0.85),
            ell(['femur_' + s, 'tibia_' + s], (sx * HX, -0.53, 0.52), (0.14, 0.14, 0.22), rot=(-20, 0, 0), k=0.09),  # ham
            cone('tibia_' + s, J('femur_' + s), J('tibia_' + s), 0.14, 0.095, k=0.05, sx=0.9),
            cone(['tibia_' + s, 'mt_' + s], J('tibia_' + s), J('tibia_' + s), 0.075, 0.074, k=0.03),
            cone('mt_' + s, J('tibia_' + s), J('mt_' + s), 0.07, 0.06, k=0.03, sx=1.15),
            ell(['mt_' + s, 'hhoof_' + s], (sx * HX, -0.44, 0.035), (0.075, 0.15, 0.035), k=0.03),  # long sole
            ell('hhoof_' + s, (sx * HX, -0.33, 0.033), (0.075, 0.045, 0.033), k=0.02),
        ]

    def color(P, Wb):
        x, y, z = P[:, 0], P[:, 1], P[:, 2]
        n = noise3(P, 6.0)
        nf = noise3(P, 11.0, 2)
        mix = lambda C, col, f: C * (1 - f[:, None]) + np.array(col) * f[:, None]
        C = np.tile(np.array((0.055, 0.031, 0.016)), (len(P), 1)) * (1 + 0.25 * n)[:, None]
        legw = np.clip(sum(Wb[b + s] for b in ('humerus_', 'radius_', 'mc_', 'fhoof_', 'femur_', 'tibia_', 'mt_', 'hhoof_')
                           for s in 'LR'), 0, 1)
        head = np.clip(Wb['head'], 0, 1)
        # dark brown legs and underside
        C = mix(C, (0.012, 0.007, 0.004), np.clip(legw * smoothstep(0.80, 0.50, z) + smoothstep(0.52, 0.40, z), 0, 1))
        # grizzled (silver / blond tipped) cape over shoulders, hump and back
        cape = smoothstep(0.80, 0.98, z) * smoothstep(-0.60, -0.05, y) * (1 - smoothstep(0.74, 0.86, y)) * (1 - 0.7 * legw)
        grz = np.clip(0.7 + 0.5 * nf + 0.3 * n, 0, 1)
        C = mix(C, (0.24, 0.18, 0.11), cape * grz * 0.9)
        # head: grizzled forehead, dark round the eyes, paler muzzle, black nose
        C = mix(C, (0.09, 0.062, 0.038), head * smoothstep(0.85, 0.93, z) * grz * 0.6)
        for s in (-1, 1):
            eye = np.exp(-((x - s * 0.10) ** 2 + (y - 0.955) ** 2 + 1.5 * (z - 0.845) ** 2) / 0.0012)
            C = mix(C, (0.010, 0.006, 0.004), eye * head * 0.85)
        C = mix(C, (0.10, 0.072, 0.046), head * smoothstep(1.02, 1.07, y) * (1 - smoothstep(1.10, 1.115, y)) * smoothstep(0.735, 0.76, z))
        C = mix(C, (0.006, 0.005, 0.005), head * smoothstep(1.095, 1.115, y) * smoothstep(0.748, 0.762, z))
        # ears: dark backs and rims
        C = mix(C, (0.016, 0.010, 0.006), np.clip(Wb['ear_L'] + Wb['ear_R'], 0, 1) * 0.6)
        # pads under the paws
        C = mix(C, (0.010, 0.009, 0.008), legw * smoothstep(0.012, 0.004, z))
        return C

    # walk: slow, rolling 4-beat lateral-sequence walk (hind foot, same-side front foot shortly after)
    walk = dict(name='4-beat lateral walk', frames=32, stride=1.30, duty=0.62,
                offsets=dict(HL=0.0, FL=0.20, HR=0.5, FR=0.70),
                center=dict(F=-0.06, H=0.02), lift=dict(F=0.10, H=0.08), flex=dict(F=55, H=-10),
                flex_stance=dict(F=0, H=0), scap=16, dtheta_push=30, dtheta_swing=45,
                bob=0.012, bob_ph=0.0, drop=0.035, surge=0.008, pitch=1.0, roll=-3.0, nod=2.5,
                neck_pitch=-5, head_pitch=2, yaw=4.0, ear=0, tail_sway=3)
    # run: rotary gallop / charge (hinds land as a pair, then the fores, a gathered suspension)
    run = dict(name='gallop', frames=15, stride=2.50, duty=0.30, freq=1,
               offsets=dict(HL=0.0, HR=0.10, FL=0.48, FR=0.58),
               center=dict(F=-0.02, H=0.0), lift=dict(F=0.20, H=0.16), flex=dict(F=60, H=-15),
               flex_stance=dict(F=0, H=0), scap=16, dtheta_push=35, dtheta_swing=40,
               bob=0.04, bob_ph=0.0, drop=0.05, surge=0.02, pitch=5.0, pitch_ph=2.2, roll=0.0, nod=4, nod_ph=0.0,
               neck_pitch=-4, head_pitch=4, yaw=1.0, ear=-15, tail_sway=2)

    def graze(rig, ung, quad_pose, head_reach):
        # head down, nose at the snow: sniffing, swinging the head, two raking strokes with the right forepaw
        def base(a):
            return {'hips': (qx(-5 * a), (0, 0, -0.04 * a), None), 'chest': (qx(-6 * a), None, None),
                    'neck1': (qx(-35 * a), None, None), 'neck2': (qx(-15 * a), None, None),
                    'head': (qx(-8 * a), None, None)}
        a0 = head_reach(rig, ung, base, 0.15, 0.0, 1.5)
        print(f'[grizzly] graze head blend {a0:.3f}')

        def fn(t, ph):
            d = base(a0)
            sweep = math.sin(2 * math.pi * ph)
            sniff = math.sin(2 * math.pi * 14 * ph) * smoothstep(0.0, 0.05, ph) * (1 - smoothstep(0.42, 0.5, ph))
            paw = bump(ph, 0.62, 0.09) + bump(ph, 0.82, 0.09)
            d['neck1'] = (qx(-35 * a0 + 5 * paw) @ qz(6 * sweep), None, None)
            d['neck2'] = (qx(-15 * a0) @ qz(6 * sweep), None, None)
            d['head'] = (qx(-8 * a0 + 2.0 * sniff - 4 * paw) @ qz(4 * sweep), None, None)
            d['ear_L'] = (qx(10 * bump(ph, 0.3, 0.05)), None, None)
            d['ear_R'] = (qx(-14 * bump(ph, 0.9, 0.05)), None, None)
            d['belly'] = (Quaternion(), None, 1.0 + 0.02 * (0.5 - 0.5 * math.cos(2 * math.pi * ph)))
            feet = {}
            for c in (0.62, 0.82):
                dd = (ph - c + 0.5) % 1.0 - 0.5
                if abs(dd) < 0.09:
                    s2 = (dd + 0.09) / 0.18
                    # reach forward and up, then drag back along the ground (raking)
                    feet['FR'] = dict(dy=0.16 * math.sin(math.pi * s2), dz=0.08 * max(0.0, math.sin(2 * math.pi * s2)),
                                      dtheta=20 * math.sin(math.pi * s2), flex=50 * max(0.0, math.sin(2 * math.pi * s2)),
                                      stance=False)
            return quad_pose(rig, ung, d, feet)[0]
        return fn

    return dict(name='grizzly', skel=sk, prims=pr, h=0.010, tris=7000, extra_tris=560, tau=0.035, sigma=0.09,
                color=color, rough=0.95, extras=grizzly_claws,
                eyes=[(0.955, 0.845, 0.014, 'head', (8, 6))],
                anim=dict(idle_frames=120, graze_frames=120, breath=0.03, walk=walk, run=run),
                graze=graze,
                shots=[('idle', 0, 'side'), ('idle', 0, 'q34'), ('walk', 8, 'side'), ('run', 5, 'side'),
                       ('graze', 40, 'q34'), ('idle', 0, 'head'), ('run', 11, 'q34'), ('idle', 0, 'headside')])


# --------------------------------------------------------------------------
# preview renders
# --------------------------------------------------------------------------
def setup_preview():
    sc = scene()
    sc.render.engine = 'BLENDER_EEVEE'
    try:
        sc.eevee.taa_render_samples = 16
    except AttributeError:
        pass
    sc.render.resolution_x, sc.render.resolution_y = 640, 420
    sc.render.image_settings.file_format = 'PNG'
    sc.view_settings.view_transform = 'Standard'
    w = sc.world or bpy.data.worlds.new('World')
    sc.world = w
    w.use_nodes = True
    bg = next(n for n in w.node_tree.nodes if n.type == 'BACKGROUND')
    bg.inputs[0].default_value = (0.55, 0.62, 0.72, 1)
    bg.inputs[1].default_value = 0.9
    coll = collection('PreviewRig')
    cam = bpy.data.objects.new('pcam', bpy.data.cameras.new('pcam'))
    coll.objects.link(cam)
    sc.camera = cam
    sun = bpy.data.objects.new('psun', bpy.data.lights.new('psun', 'SUN'))
    sun.data.energy = 3.5
    sun.rotation_euler = (50 * D2R, 0, 35 * D2R)
    coll.objects.link(sun)
    bpy.ops.mesh.primitive_plane_add(size=40)
    g = bpy.context.active_object
    g.name = 'pground'
    for c in g.users_collection:
        c.objects.unlink(g)
    coll.objects.link(g)
    m = make_material('pground_mat', 0.9, (0.75, 0.78, 0.82), use_vcol=False)
    g.data.materials.append(m)
    return cam


def look_at(cam, loc, target, lens=50):
    cam.location = loc
    d = Vector(target) - Vector(loc)
    cam.rotation_euler = d.to_track_quat('-Z', 'Y').to_euler()
    cam.data.lens = lens


def render_previews(name, arm, shots, size):
    """shots: list of (anim or None, frame, view). Renders and tiles them into one PNG (2 columns)."""
    sc = scene()
    cam = sc.camera
    for o in sc.objects:
        if o.type in ('MESH', 'ARMATURE') and not o.name.startswith('p'):
            top = o if o.parent is None else o.parent
            o.hide_render = top.name != arm.name
    ad = arm.animation_data
    os.makedirs(PREVIEW, exist_ok=True)
    tiles = []
    L, H = size
    for anim, frame, view in shots:
        for tr in ad.nla_tracks:
            tr.mute = True
        ad.action = next(t for t in ad.nla_tracks if t.name == anim).strips[0].action if anim else None
        if anim is None:
            for pb in arm.pose.bones:
                pb.matrix_basis = Matrix.Identity(4)
        sc.frame_set(frame)
        tz = H * 0.5
        dist = L * 2.3
        if view == 'side':
            look_at(cam, (dist, 0.0, tz), (0, 0, tz))
        elif view == 'q34':
            look_at(cam, (dist * 0.62, dist * 0.78, tz * 1.3), (0, 0, tz))
        elif view == 'rear34':
            look_at(cam, (-dist * 0.55, -dist * 0.8, tz * 1.5), (0, 0, tz))
        elif view == 'head':
            hp = arm.pose.bones['head'].tail if anim else arm.data.bones['head'].tail_local
            hp = arm.matrix_world @ Vector(hp)
            look_at(cam, (hp.x + L * 0.75, hp.y + L * 0.55, hp.z + L * 0.08), hp - Vector((0, L * 0.12, 0)))
        elif view == 'headside':
            hp = arm.matrix_world @ Vector(arm.data.bones['head'].head_local)
            look_at(cam, (hp.x + L * 1.3, hp.y + L * 0.05, hp.z), hp + Vector((0, L * 0.05, 0)))
        elif view == 'front':
            look_at(cam, (0.0, dist, tz), (0, 0, tz))
        path = PREVIEW + f'_{name}_{len(tiles)}.png'
        sc.render.filepath = path
        bpy.ops.render.render(write_still=True)
        tiles.append(path)
    ad.action = None
    for tr in ad.nla_tracks:
        tr.mute = False
    # tile
    imgs = [bpy.data.images.load(p) for p in tiles]
    w, h = imgs[0].size
    cols = 2
    rows = (len(imgs) + 1) // 2
    canvas = np.ones((rows * h, cols * w, 4), np.float32)
    for i, im in enumerate(imgs):
        px = np.array(im.pixels[:], np.float32).reshape(h, w, 4)
        r, c = rows - 1 - i // cols, i % cols
        canvas[r * h:(r + 1) * h, c * w:(c + 1) * w] = px
    out = bpy.data.images.new(name + '_sheet', cols * w, rows * h, alpha=True)
    out.pixels = canvas.ravel()
    out.filepath_raw = PREVIEW + f'{name}.png'
    out.file_format = 'PNG'
    out.save()
    for im in imgs:
        bpy.data.images.remove(im)
    for p in tiles:
        os.remove(p)
    for o in sc.objects:
        o.hide_render = False
    print(f'[{name}] preview -> {PREVIEW}{name}.png')


# --------------------------------------------------------------------------
# export
# --------------------------------------------------------------------------
def export_animal(name, arm, mesh):
    vl = bpy.context.view_layer
    for o in vl.objects:
        o.select_set(False)
    arm.select_set(True)
    mesh.select_set(True)
    vl.objects.active = arm
    for pb in arm.pose.bones:
        pb.matrix_basis = Matrix.Identity(4)
    raw = SRC + name + '_raw.glb'
    os.makedirs(SRC, exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=raw, export_format='GLB', use_selection=True, export_yup=True,
        export_texcoords=False, export_normals=True, export_tangents=False,
        export_materials='EXPORT', export_vertex_color='MATERIAL', export_all_vertex_colors=False,
        export_cameras=False, export_lights=False, export_extras=False,
        export_skins=True, export_influence_nb=4, export_all_influences=False, export_def_bones=False,
        export_animations=True, export_animation_mode='NLA_TRACKS', export_force_sampling=True,
        export_frame_step=1, export_optimize_animation_size=False, export_anim_slide_to_zero=True,
        export_reset_pose_bones=True, export_rest_position_armature=True, export_morph=False)
    return raw


def pack(raw, out):
    r = subprocess.run([GLTFPACK, '-i', raw, '-o', out, '-cc', '-kn', '-km'], capture_output=True, text=True)
    print(r.stdout.strip(), r.stderr.strip())
    if r.returncode != 0:
        raise RuntimeError('gltfpack failed')
    return os.path.getsize(out)


# --------------------------------------------------------------------------
SPECS = {'moose': moose_spec, 'caribou': caribou_spec, 'hare': hare_spec, 'grizzly': grizzly_spec}


def build_animal(name, do_preview=True, do_pack=True):
    spec = SPECS[name]()
    coll = collection('Animal_' + name)
    arm = build_armature(name, coll, spec['skel'])
    mesh = build_model(spec, coll)
    mesh.parent = arm
    md = mesh.modifiers.new('rig', 'ARMATURE')
    md.object = arm
    info = spec.get('make_anims', make_quadruped_anims)(arm, spec)
    if do_preview:
        L = max(spec['skel'].tail('head').y - spec['skel'].tail('tail').y, 0.5)
        H = max(b[2].z for b in spec['skel'].bones)
        gaits = [g for g in ('walk', 'run', 'hop') if any(t.name == g for t in arm.animation_data.nla_tracks)]
        gshots = []
        for g in gaits:
            n = int(round(info[g]['duration'] * FPS))
            gshots += [(g, round(n * k / 4), 'side') for k in range(4)]
        render_previews(name + '_gait', arm, gshots, (max(spec['skel'].tail('head').y - spec['skel'].tail('tail').y, 0.5),
                                                       max(b[2].z for b in spec['skel'].bones)))
        render_previews(name, arm, spec.get('shots', [('idle', 0, 'side'), ('idle', 0, 'q34'),
                                                      ('walk', 8, 'side'), ('run', 5, 'side'),
                                                      ('graze', 40, 'q34'), ('idle', 0, 'head')]),
                        (L, H))
    raw = export_animal(name, arm, mesh)
    res = dict(raw_bytes=os.path.getsize(raw), tris=tri_count(mesh.data), anims=info)
    if do_pack:
        res['bytes'] = pack(raw, OUT_DIR + name + '.glb')
    return res


if __name__ == '__main__':
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    names = [a for a in ANIMALS if a in argv] or (list(SPECS) if '--all' in argv else [])
    sc = scene()
    for o in list(sc.objects):
        bpy.data.objects.remove(o)
    setup_preview()
    results = {}
    for n in names:
        results[n] = build_animal(n, '--nopreview' not in argv, '--nopack' not in argv)
    js_path = OUT_DIR + 'animals.json'
    data = json.load(open(js_path)) if os.path.exists(js_path) else {}
    for n, r in results.items():
        data[n] = {a: {k: v for k, v in d.items() if k in ('duration', 'stride')} for a, d in r['anims'].items()}
    if names and '--nopack' not in argv:
        with open(js_path, 'w') as f:
            json.dump(data, f, indent=1)
    print('\n==== animals ====')
    for n, r in results.items():
        print(f"{n}: {r['tris']} tris, raw {r['raw_bytes']} B, packed {r.get('bytes')} B")
        for a, d in r['anims'].items():
            print(f"   {a:6s} " + ', '.join(f'{k}={v}' for k, v in d.items()))
