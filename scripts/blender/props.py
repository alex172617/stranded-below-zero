"""
STRANDED: BELOW ZERO -- two station props built in Blender from code: the station standby generator
(an open-frame contractor generator on a timber skid sled, with an optional corrugated lean-to roof
sheet) and the cabin bunk (a hand-built timber bunk with a worn tufted mattress, a cloth-simulated
wool camp blanket with its top folded back, a creased pillow and a rolled sleeping bag at the foot).
Generic designs: no manufacturer's product is reproduced and nothing carries a logo, brand or
readable text.

Runs headless only (Blender 5.x):

    blender --background --factory-startup --python scripts/blender/props.py -- generator bunk
    blender --background --factory-startup --python scripts/blender/props.py -- generator --quick
    blender --background --factory-startup --python scripts/blender/props.py -- --preview generator

`generator` / `bunk` build, bake, export (assets-src/props/export/<name>_raw.glb) and compress with the
repo's gltfpack (assets-src/props/out/<name>.glb). `--quick` skips baking and renders the procedural
materials straight away (for checking proportions). `--preview <name>` imports the compressed GLB into
a fresh scene, prints the node contract, bounds and triangle counts, and renders EEVEE previews to
assets-src/props/preview/.

Method: every part is a bmesh primitive (bevelled boxes, lathes, prisms, swept tubes) built in model
space, bevelled and given weighted normals. Each part carries a `lc` attribute (its position in the
part's own frame) and a random `pid`, which the procedural Cycles materials read (worn paint with edge
chips, rust streaks, cast aluminium, rubber, weathered or aged timber, ticking, wool...). The parts of
each prop are joined, unwrapped into one atlas per material group and baked in Cycles (base colour,
roughness, metallic, ambient occlusion, tangent-space normal), so the exported model has one material
per group with baked textures (WebP, at most 1024 px). The blanket is a cloth simulation run headless
against the mattress, pillow and frame, then applied. No external textures, scans or downloads.

Coordinates (Blender): +X right, +Y back, +Z up, metres. The glTF exporter turns Blender -Y into
three.js +Z, so the generator's front (control panel, pull start, intake, cable) is built facing -Y
and the bunk's head is built at +Y.

Exported node contract:
  generator.glb
    generator      root (origin at the centre of the skid footprint, at the skid bottoms)
      generator_body   frame, engine, alternator, tank, panel, skid (materials generator_metal, generator_wood)
      run_lamp         the panel's run lamp lens, material run_lamp (emissive off; the game animates it)
      intake           empty at the centre of the air-intake grille face
      cable_port       empty at the end of the power-cable stub (the cable leaves towards +Z, sloping down)
      pull_handle      empty at the recoil starter's T-handle
    shelter_roof   corrugated steel roof sheet on two purlins, origin at its centre, flat (material shelter_roof)
  bunk.glb
    bunk           root (origin at the floor centre of the footprint, head towards -Z)
      bunk_body        frame, mattress, pillow, blanket, bedroll (materials bunk_wood, bunk_soft, bunk_blanket)
      sleep_point      empty on the mattress at the chest of someone lying on it
"""
import bpy, bmesh, math, os, re, sys, random, subprocess, time
import numpy as np
from mathutils import Vector, Matrix, Euler
from mathutils.bvhtree import BVHTree

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..')) + os.sep
BASE = ROOT + 'assets-src/props/'
EXPORT = BASE + 'export/'
OUT = BASE + 'out/'
PREVIEW = BASE + 'preview/'
TEXDIR = BASE + 'textures/'
GLTFPACK = ROOT + 'node_modules/.bin/gltfpack'
D2R = math.pi / 180
QUICK = '--quick' in sys.argv

PARTS = {}      # material group -> list of part objects
MATINFO = {}    # procedural material name -> sockets used by the bake modes


# --------------------------------------------------------------------------
# scene and objects
# --------------------------------------------------------------------------
def reset():
    sc = bpy.context.scene
    for o in list(bpy.data.objects):
        bpy.data.objects.remove(o)
    for coll in (bpy.data.meshes, bpy.data.curves, bpy.data.materials, bpy.data.images,
                 bpy.data.node_groups, bpy.data.lights, bpy.data.cameras, bpy.data.worlds):
        for d in list(coll):
            coll.remove(d)
    PARTS.clear()
    MATINFO.clear()
    sc.frame_start, sc.frame_end = 1, 250
    sc.frame_set(1)
    return sc


def link(ob):
    bpy.context.scene.collection.objects.link(ob)
    return ob


def mesh_obj(name, bm, mat=None):
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    ob = link(bpy.data.objects.new(name, me))
    if mat is not None:
        me.materials.append(mat)
    return ob


def empty(name, loc, parent=None, size=0.05):
    e = link(bpy.data.objects.new(name, None))
    e.empty_display_size = size
    e.location = loc
    if parent is not None:
        e.parent = parent
    return e


def apply_mods(ob):
    dg = bpy.context.evaluated_depsgraph_get()
    ev = ob.evaluated_get(dg)
    me = bpy.data.meshes.new_from_object(ev, preserve_all_data_layers=True, depsgraph=dg)
    old = ob.data
    ob.modifiers.clear()
    ob.data = me
    me.name = ob.name
    if old.users == 0:
        bpy.data.meshes.remove(old)


def select_only(ob):
    vl = bpy.context.view_layer
    for o in bpy.context.scene.objects:
        o.select_set(False)
    ob.select_set(True)
    vl.objects.active = ob


def join(obs, name):
    obs = [o for o in obs if o is not None]
    if len(obs) == 1:
        obs[0].name = obs[0].data.name = name
        return obs[0]
    select_only(obs[0])
    for o in obs[1:]:
        o.select_set(True)
    with bpy.context.temp_override(active_object=obs[0], object=obs[0], selected_objects=obs,
                                   selected_editable_objects=obs):
        bpy.ops.object.join()
    ob = obs[0]
    ob.name = ob.data.name = name
    return ob


def tri_count(ob):
    ob.data.calc_loop_triangles()
    return len(ob.data.loop_triangles)


# --------------------------------------------------------------------------
# frames (4x4 matrices) and geometry primitives; every primitive returns a bmesh in its local frame
# --------------------------------------------------------------------------
def frame(loc=(0, 0, 0), rot=(0, 0, 0), z=None, x=None):
    """Matrix at loc. Either Euler degrees `rot`, or a local Z axis `z` (with optional X hint)."""
    if z is not None:
        zv = Vector(z).normalized()
        hint = Vector(x) if x is not None else (Vector((0, 0, 1)) if abs(zv.z) < 0.9 else Vector((1, 0, 0)))
        xv = (hint - zv * hint.dot(zv)).normalized()
        yv = zv.cross(xv)
        m = Matrix((xv, yv, zv)).transposed().to_4x4()
    else:
        m = Euler([r * D2R for r in rot], 'XYZ').to_matrix().to_4x4()
    m.translation = Vector(loc)
    return m


def bm_box(sx, sy, sz):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.scale(bm, vec=(sx, sy, sz), verts=bm.verts)
    return bm


def bm_cyl(r, h, segs=16, r2=None, caps=True, center=True):
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=caps, cap_tris=False, segments=segs, radius1=r,
                          radius2=r if r2 is None else r2, depth=h)
    if not center:
        bmesh.ops.translate(bm, vec=(0, 0, h / 2), verts=bm.verts)
    return bm


def superellipse(t, n):
    c, s = math.cos(t), math.sin(t)
    return (math.copysign(abs(c) ** (2 / n), c), math.copysign(abs(s) ** (2 / n), s))


def bm_lathe(profile, segs=24, n=2.0, sx=1.0, sy=1.0, a0=0.0, a1=None, close_ends=True, inset=None):
    """Surface of revolution about local Z. profile: [(r, z), ...] from bottom to top. A radius of 0
    makes a pole. n > 2 makes a squarish (superellipse) section scaled by sx, sy. a0/a1 limit the sweep
    (open sheet). Returns (bm, rings) where rings[i] is the vert list of profile point i."""
    bm = bmesh.new()
    full = a1 is None
    span = 2 * math.pi if full else (a1 - a0)
    cols = segs if full else segs + 1
    rings = []
    for r, z in profile:
        if r <= 1e-7 and full:
            rings.append([bm.verts.new((0, 0, z))])
            continue
        ring = []
        for j in range(cols):
            t = a0 + span * j / segs
            ex, ey = superellipse(t, n) if n != 2.0 else (math.cos(t), math.sin(t))
            ring.append(bm.verts.new((r * ex * sx, r * ey * sy, z)))
        rings.append(ring)
    for i in range(len(rings) - 1):
        A, B = rings[i], rings[i + 1]
        if len(A) == 1 and len(B) == 1:
            continue
        if len(A) == 1:
            for j in range(segs):
                bm.faces.new((A[0], B[j], B[(j + 1) % len(B)]))
        elif len(B) == 1:
            for j in range(segs):
                bm.faces.new((A[(j + 1) % len(A)], A[j], B[0]))
        else:
            for j in range(segs if full else segs):
                j1 = (j + 1) % cols if full else j + 1
                bm.faces.new((A[j], A[j1], B[j1], B[j]))
    if not full and close_ends:
        uniq = rings[:-1] if profile[0] == profile[-1] else rings
        for j in (0, segs):
            vs = [r[j] for r in uniq]
            if len(vs) >= 3:
                try:
                    bm.faces.new(vs if j else list(reversed(vs)))
                except ValueError:
                    pass
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-7)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.normal_update()
    return bm, rings


def bm_prism(outline, depth, holes=None):
    """Extrude a 2D outline [(x, y), ...] (counter-clockwise) along local Z from 0 to depth."""
    bm = bmesh.new()
    vs = [bm.verts.new((x, y, 0)) for x, y in outline]
    f = bm.faces.new(vs)
    res = bmesh.ops.extrude_face_region(bm, geom=[f])
    nv = [e for e in res['geom'] if isinstance(e, bmesh.types.BMVert)]
    bmesh.ops.translate(bm, vec=(0, 0, depth), verts=nv)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return bm


def bm_ring_plate(outer, inner, depth):
    """Plate with a hole: outer and inner outlines with the same number of points."""
    bm = bmesh.new()
    for z, flip in ((0, True), (depth, False)):
        pass
    O0 = [bm.verts.new((x, y, 0)) for x, y in outer]
    I0 = [bm.verts.new((x, y, 0)) for x, y in inner]
    O1 = [bm.verts.new((x, y, depth)) for x, y in outer]
    I1 = [bm.verts.new((x, y, depth)) for x, y in inner]
    n = len(outer)
    for j in range(n):
        k = (j + 1) % n
        bm.faces.new((O0[k], O0[j], I0[j], I0[k]))
        bm.faces.new((O1[j], O1[k], I1[k], I1[j]))
        bm.faces.new((O0[j], O0[k], O1[k], O1[j]))
        bm.faces.new((I0[k], I0[j], I1[j], I1[k]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return bm


def rounded_path(pts, radius, seg=6):
    """Polyline with every inner corner replaced by an arc of `radius` (radius may be a list)."""
    pts = [Vector(p) for p in pts]
    out = [pts[0]]
    for i in range(1, len(pts) - 1):
        r = radius[i] if isinstance(radius, (list, tuple)) else radius
        a, b, c = pts[i - 1], pts[i], pts[i + 1]
        d1, d2 = (a - b), (c - b)
        l1, l2 = d1.length, d2.length
        d1.normalize(); d2.normalize()
        ang = d1.angle(d2)
        if r <= 0 or ang > math.pi - 1e-3:
            out.append(b)
            continue
        t = min(r / math.tan(ang / 2), l1 * 0.49, l2 * 0.49)
        p1, p2 = b + d1 * t, b + d2 * t
        # quadratic-ish arc: slerp around the corner centre
        bis = (d1 + d2).normalized()
        rr = t * math.tan(ang / 2)
        cen = b + bis * (rr / math.sin(ang / 2))
        v1, v2 = p1 - cen, p2 - cen
        for k in range(seg + 1):
            f = k / seg
            v = v1.slerp(v2, f) if v1.length > 1e-9 else v1
            out.append(cen + v.normalized() * rr)
    out.append(pts[-1])
    return out


def bm_tube(path, r, segs=12, caps=True, closed=False, rs=None, flat=None):
    """Sweep a circle (or a w x h rectangle if flat=(w, h)) along a polyline, parallel-transport frames."""
    P = [Vector(p) for p in path]
    n = len(P)
    T = []
    for i in range(n):
        if closed:
            t = (P[(i + 1) % n] - P[i - 1])
        elif i == 0:
            t = P[1] - P[0]
        elif i == n - 1:
            t = P[-1] - P[-2]
        else:
            t = (P[i + 1] - P[i]).normalized() + (P[i] - P[i - 1]).normalized()
        T.append(t.normalized())
    up = Vector((0, 0, 1)) if abs(T[0].z) < 0.9 else Vector((1, 0, 0))
    N = (up - T[0] * up.dot(T[0])).normalized()
    bm = bmesh.new()
    rings = []
    if flat:
        w, h = flat
        prof = [(-w / 2, -h / 2), (w / 2, -h / 2), (w / 2, h / 2), (-w / 2, h / 2)]
    else:
        prof = [(math.cos(2 * math.pi * j / segs), math.sin(2 * math.pi * j / segs)) for j in range(segs)]
    for i in range(n):
        if i > 0:
            # parallel transport
            axis = T[i - 1].cross(T[i])
            if axis.length > 1e-8:
                ang = T[i - 1].angle(T[i])
                N = Matrix.Rotation(ang, 3, axis.normalized()) @ N
            N = (N - T[i] * N.dot(T[i])).normalized()
        B = T[i].cross(N)
        # mitre scale at corners keeps the tube width constant
        sc = 1.0
        if 0 < i < n - 1:
            a = (P[i] - P[i - 1]).normalized().angle((P[i + 1] - P[i]).normalized())
            sc = 1.0 / max(math.cos(a / 2), 0.5)
        rr = r if rs is None else rs[i]
        ring = []
        for (px, py) in prof:
            if flat:
                off = N * py + B * px
            else:
                off = (N * py + B * px) * rr
            ring.append(bm.verts.new(P[i] + off * (1 if flat else 1)))
        rings.append(ring)
    m = len(prof)
    last = n if closed else n - 1
    for i in range(last):
        A, Bv = rings[i], rings[(i + 1) % n]
        for j in range(m):
            k = (j + 1) % m
            bm.faces.new((A[j], A[k], Bv[k], Bv[j]))
    if caps and not closed:
        bm.faces.new(list(reversed(rings[0])))
        bm.faces.new(rings[-1])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return bm


def grid_box(xs, ys, zs):
    """Quad surface of a box sampled on the given coordinate lists (shared seam verts)."""
    bm = bmesh.new()
    V = {}
    nx, ny, nz = len(xs), len(ys), len(zs)

    def v(i, j, k):
        key = (i, j, k)
        if key not in V:
            V[key] = bm.verts.new((xs[i], ys[j], zs[k]))
        return V[key]
    for i in range(nx - 1):
        for j in range(ny - 1):
            bm.faces.new((v(i, j, nz - 1), v(i + 1, j, nz - 1), v(i + 1, j + 1, nz - 1), v(i, j + 1, nz - 1)))
            bm.faces.new((v(i, j + 1, 0), v(i + 1, j + 1, 0), v(i + 1, j, 0), v(i, j, 0)))
    for i in range(nx - 1):
        for k in range(nz - 1):
            bm.faces.new((v(i, 0, k), v(i + 1, 0, k), v(i + 1, 0, k + 1), v(i, 0, k + 1)))
            bm.faces.new((v(i, ny - 1, k + 1), v(i + 1, ny - 1, k + 1), v(i + 1, ny - 1, k), v(i, ny - 1, k)))
    for j in range(ny - 1):
        for k in range(nz - 1):
            bm.faces.new((v(0, j, k + 1), v(0, j + 1, k + 1), v(0, j + 1, k), v(0, j, k)))
            bm.faces.new((v(nx - 1, j, k), v(nx - 1, j + 1, k), v(nx - 1, j + 1, k + 1), v(nx - 1, j, k + 1)))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return bm


def dense(a, b, step, edge=None, edge_steps=()):
    """Coordinates from a to b with roughly `step` spacing plus extra samples near both ends."""
    n = max(2, int(round((b - a) / step)))
    s = set(a + (b - a) * i / n for i in range(n + 1))
    for e in edge_steps:
        s.add(a + e)
        s.add(b - e)
    return sorted(s)


# --------------------------------------------------------------------------
# parts: place a local bmesh with a frame, bevel, weighted normals, lc/pid attributes
# --------------------------------------------------------------------------
def part(name, bm, M, mat, group, bevel=0.0, segs=2, angle=40, sharp=35, wn=True, smooth=True,
         bevel_angle=None, clamp=True):
    bmesh.ops.transform(bm, matrix=M, verts=bm.verts)
    ob = mesh_obj(name, bm, mat)
    me = ob.data
    if bevel > 0:
        md = ob.modifiers.new('bev', 'BEVEL')
        md.width = bevel
        md.segments = segs
        md.limit_method = 'ANGLE'
        md.angle_limit = (bevel_angle or angle) * D2R
        md.use_clamp_overlap = clamp
        apply_mods(ob)
        me = ob.data
    if smooth:
        me.polygons.foreach_set('use_smooth', [True] * len(me.polygons))
        me.set_sharp_from_angle(angle=sharp * D2R)
        if wn:
            md = ob.modifiers.new('wn', 'WEIGHTED_NORMAL')
            md.keep_sharp = True
            md.weight = 50
            md.mode = 'FACE_AREA'
            apply_mods(ob)
            me = ob.data
    set_part_attrs(ob, M)
    PARTS.setdefault(group, []).append(ob)
    return ob


def set_part_attrs(ob, M, pid=None):
    me = ob.data
    inv = M.inverted()
    co = np.empty(len(me.vertices) * 3, np.float32)
    me.vertices.foreach_get('co', co)
    co = co.reshape(-1, 3)
    R = np.array(inv.to_3x3())
    t = np.array(inv.translation)
    lc = co @ R.T + t
    a = me.attributes.get('lc') or me.attributes.new('lc', 'FLOAT_VECTOR', 'POINT')
    a.data.foreach_set('vector', lc.astype(np.float32).ravel())
    p = me.attributes.get('pid') or me.attributes.new('pid', 'FLOAT', 'POINT')
    if pid is None:
        pid = random.Random(ob.name).random()
    p.data.foreach_set('value', [pid] * len(me.vertices))


def P(name, bm, loc=(0, 0, 0), rot=(0, 0, 0), mat=None, group='main', **kw):
    return part(name, bm, frame(loc, rot), mat, group, **kw)


# --------------------------------------------------------------------------
# shader graph builder
# --------------------------------------------------------------------------
class G:
    def __init__(self, mat):
        self.mat = mat
        self.nt = mat.node_tree
        self.nt.nodes.clear()
        self._cache = {}

    def node(self, t, **props):
        n = self.nt.nodes.new(t)
        for k, v in props.items():
            setattr(n, k, v)
        return n

    def _set(self, sock, v):
        if isinstance(v, bpy.types.NodeSocket):
            self.nt.links.new(v, sock)
        elif isinstance(v, (tuple, list)):
            if len(v) == 3 and sock.type == 'RGBA':
                sock.default_value = (*v, 1)
            else:
                sock.default_value = v
        else:
            if sock.type == 'RGBA':
                sock.default_value = (v, v, v, 1)
            elif sock.type == 'VECTOR':
                sock.default_value = (v, v, v)
            else:
                sock.default_value = v

    def math(self, op, a, b=None, c=None, clamp=False):
        n = self.node('ShaderNodeMath', operation=op, use_clamp=clamp)
        self._set(n.inputs[0], a)
        if b is not None:
            self._set(n.inputs[1], b)
        if c is not None:
            self._set(n.inputs[2], c)
        return n.outputs[0]

    def add(self, a, b): return self.math('ADD', a, b)
    def sub(self, a, b): return self.math('SUBTRACT', a, b)
    def mul(self, a, b): return self.math('MULTIPLY', a, b)
    def div(self, a, b): return self.math('DIVIDE', a, b)
    def mx(self, a, b): return self.math('MAXIMUM', a, b)
    def mn(self, a, b): return self.math('MINIMUM', a, b)
    def clamp01(self, a): return self.math('MULTIPLY', a, 1.0, clamp=True)
    def frac(self, a): return self.math('FRACT', a)
    def absf(self, a): return self.math('ABSOLUTE', a)
    def sin(self, a): return self.math('SINE', a)
    def pow(self, a, b): return self.math('POWER', a, b)
    def one_minus(self, a): return self.math('SUBTRACT', 1.0, a)
    def madd(self, a, m, b): return self.math('MULTIPLY_ADD', a, m, b)

    def lerp(self, f, a, b):
        n = self.node('ShaderNodeMix', data_type='FLOAT', clamp_factor=True)
        self._set(n.inputs['Factor'], f)
        self._set(next(s for s in n.inputs if s.identifier == 'A_Float'), a)
        self._set(next(s for s in n.inputs if s.identifier == 'B_Float'), b)
        return next(s for s in n.outputs if s.identifier == 'Result_Float')

    def mix(self, f, a, b, blend='MIX'):
        n = self.node('ShaderNodeMix', data_type='RGBA', blend_type=blend, clamp_factor=True)
        self._set(n.inputs['Factor'], f)
        self._set(next(s for s in n.inputs if s.identifier == 'A_Color'), a)
        self._set(next(s for s in n.inputs if s.identifier == 'B_Color'), b)
        return next(s for s in n.outputs if s.identifier == 'Result_Color')

    def smooth(self, e0, e1, x):
        n = self.node('ShaderNodeMapRange', interpolation_type='SMOOTHSTEP', clamp=True)
        if e0 > e1:   # falling edge
            self._set(n.inputs['From Min'], e1)
            self._set(n.inputs['From Max'], e0)
            self._set(n.inputs['To Min'], 1.0)
            self._set(n.inputs['To Max'], 0.0)
        else:
            self._set(n.inputs['From Min'], e0)
            self._set(n.inputs['From Max'], e1)
        self._set(n.inputs['Value'], x)
        return n.outputs['Result']

    def remap(self, x, a, b, c=0.0, d=1.0):
        n = self.node('ShaderNodeMapRange', clamp=True)
        self._set(n.inputs['Value'], x)
        self._set(n.inputs['From Min'], a)
        self._set(n.inputs['From Max'], b)
        self._set(n.inputs['To Min'], c)
        self._set(n.inputs['To Max'], d)
        return n.outputs['Result']

    def vmath(self, op, a, b=None, scale=None):
        n = self.node('ShaderNodeVectorMath', operation=op)
        self._set(n.inputs[0], a)
        if b is not None:
            self._set(n.inputs[1], b)
        if scale is not None:
            self._set(n.inputs['Scale'], scale)
        return n.outputs['Value'] if op in ('DOT_PRODUCT', 'LENGTH', 'DISTANCE') else n.outputs['Vector']

    def vscale(self, v, s):
        if isinstance(s, (tuple, list)):
            return self.vmath('MULTIPLY', v, s)
        return self.vmath('SCALE', v, scale=s)

    def sep(self, v):
        n = self.node('ShaderNodeSeparateXYZ')
        self._set(n.inputs[0], v)
        return n.outputs[0], n.outputs[1], n.outputs[2]

    def comb(self, x, y, z):
        n = self.node('ShaderNodeCombineXYZ')
        self._set(n.inputs[0], x); self._set(n.inputs[1], y); self._set(n.inputs[2], z)
        return n.outputs[0]

    def noise(self, v, scale=1.0, detail=2.0, rough=0.5, dist=0.0, color=False, dim='3D', lac=2.0):
        n = self.node('ShaderNodeTexNoise', noise_dimensions=dim)
        if v is not None:
            self._set(n.inputs['Vector'], v)
        self._set(n.inputs['Scale'], scale)
        self._set(n.inputs['Detail'], detail)
        self._set(n.inputs['Roughness'], rough)
        self._set(n.inputs['Distortion'], dist)
        self._set(n.inputs['Lacunarity'], lac)
        return n.outputs['Color'] if color else n.outputs['Fac']

    def voronoi(self, v, scale=1.0, feature='F1', out='Distance', rand=1.0):
        n = self.node('ShaderNodeTexVoronoi', feature=feature)
        self._set(n.inputs['Vector'], v)
        self._set(n.inputs['Scale'], scale)
        self._set(n.inputs['Randomness'], rand)
        return n.outputs[out]

    def attr_vec(self, name):
        key = ('av', name)
        if key not in self._cache:
            self._cache[key] = self.node('ShaderNodeAttribute', attribute_type='GEOMETRY', attribute_name=name)
        return self._cache[key].outputs['Vector']

    def attr_fac(self, name):
        key = ('av', name)
        if key not in self._cache:
            self._cache[key] = self.node('ShaderNodeAttribute', attribute_type='GEOMETRY', attribute_name=name)
        return self._cache[key].outputs['Fac']

    def geo(self, out):
        if 'geo' not in self._cache:
            self._cache['geo'] = self.node('ShaderNodeNewGeometry')
        return self._cache['geo'].outputs[out]

    def uv(self):
        if 'uv' not in self._cache:
            self._cache['uv'] = self.node('ShaderNodeTexCoord')
        return self._cache['uv'].outputs['UV']

    def edge(self, radius=0.004, gain=10.0):
        b = self.node('ShaderNodeBevel', samples=8)
        b.inputs['Radius'].default_value = radius
        d = self.vmath('DOT_PRODUCT', b.outputs['Normal'], self.geo('Normal'))
        return self.math('MULTIPLY', self.one_minus(d), gain, clamp=True)

    def convex(self, dist=0.012, gain=2.2):
        """Convex-edge mask (works on modelled bevels): ambient occlusion sampled inside the surface."""
        n = self.node('ShaderNodeAmbientOcclusion', samples=16, inside=True, only_local=True)
        n.inputs['Distance'].default_value = dist
        return self.math('MULTIPLY', self.one_minus(n.outputs['AO']), gain, clamp=True)

    def ao(self, dist=0.05, only_local=False):
        n = self.node('ShaderNodeAmbientOcclusion', samples=16, only_local=only_local)
        n.inputs['Distance'].default_value = dist
        return n.outputs['AO']

    def ramp(self, x, stops):
        n = self.node('ShaderNodeValToRGB')
        cr = n.color_ramp
        while len(cr.elements) > len(stops):
            cr.elements.remove(cr.elements[-1])
        while len(cr.elements) < len(stops):
            cr.elements.new(0.5)
        for el, (pos, col) in zip(cr.elements, stops):
            el.position = pos
            el.color = (*col, 1) if len(col) == 3 else col
        self._set(n.inputs[0], x)
        return n.outputs['Color']

    def finish(self, color, rough, metal=0.0, height=None, bump_dist=0.0006, ao=None, emission=None):
        """Principled preview + emission branch for baking. Stores the sockets for bake modes."""
        nt = self.nt
        out = self.node('ShaderNodeOutputMaterial')
        p = self.node('ShaderNodeBsdfPrincipled')
        self._set(p.inputs['Base Color'], color)
        self._set(p.inputs['Roughness'], rough)
        self._set(p.inputs['Metallic'], metal)
        if height is not None:
            b = self.node('ShaderNodeBump')
            b.inputs['Distance'].default_value = bump_dist
            b.inputs['Strength'].default_value = 1.0
            self._set(b.inputs['Height'], height)
            nt.links.new(b.outputs['Normal'], p.inputs['Normal'])
        e = self.node('ShaderNodeEmission')
        img = self.node('ShaderNodeTexImage')
        nt.links.new(p.outputs[0], out.inputs['Surface'])
        def as_sock(v):
            if isinstance(v, bpy.types.NodeSocket):
                return v
            n = self.node('ShaderNodeValue')
            n.outputs[0].default_value = float(v) if not isinstance(v, (tuple, list)) else v[0]
            return n.outputs[0]
        if isinstance(color, (tuple, list)):
            cn = self.node('ShaderNodeRGB')
            cn.outputs[0].default_value = (*color, 1)
            color = cn.outputs[0]
        MATINFO[self.mat.name] = dict(color=color, rough=as_sock(rough), metal=as_sock(metal),
                                      ao=as_sock(ao if ao is not None else self.ao(0.08)),
                                      P=p, E=e, O=out, IMG=img)
        return self.mat


def new_mat(name):
    m = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    m.use_nodes = True
    return m


def set_bake_mode(mat, mode):
    info = MATINFO[mat.name]
    nt = mat.node_tree
    out, e = info['O'], info['E']
    for l in list(out.inputs['Surface'].links):
        nt.links.remove(l)
    for l in list(e.inputs['Color'].links):
        nt.links.remove(l)
    if mode == 'normal' or mode == 'shade':
        nt.links.new(info['P'].outputs[0], out.inputs['Surface'])
    else:
        nt.links.new(info[mode], e.inputs['Color'])
        nt.links.new(e.outputs[0], out.inputs['Surface'])


# --------------------------------------------------------------------------
# Cycles baking into one atlas per material group
# --------------------------------------------------------------------------
def cycles_setup(samples=32):
    sc = bpy.context.scene
    sc.render.engine = 'CYCLES'
    try:
        prefs = bpy.context.preferences.addons['cycles'].preferences
        prefs.compute_device_type = 'METAL'
        prefs.get_devices()
        for d in prefs.devices:
            d.use = True
        sc.cycles.device = 'GPU'
    except Exception as ex:
        print('cycles: CPU', ex)
        sc.cycles.device = 'CPU'
    sc.cycles.samples = samples
    sc.cycles.use_denoising = False
    sc.render.bake.margin = 6
    sc.render.bake.margin_type = 'EXTEND'


def uv_unwrap(ob, margin=0.003, angle=60):
    select_only(ob)
    with bpy.context.temp_override(active_object=ob, object=ob, selected_objects=[ob],
                                   selected_editable_objects=[ob]):
        bpy.ops.object.mode_set(mode='EDIT')
        bpy.ops.mesh.select_all(action='SELECT')
        bpy.ops.uv.smart_project(angle_limit=angle * D2R, island_margin=margin, area_weight=0.0,
                                 correct_aspect=True, scale_to_bounds=False)
        try:
            bpy.ops.uv.pack_islands(margin=margin, rotate=True, shape_method='CONCAVE')
        except TypeError:
            bpy.ops.uv.pack_islands(margin=margin, rotate=True)
        bpy.ops.object.mode_set(mode='OBJECT')


def img_to_np(img):
    a = np.empty(img.size[0] * img.size[1] * 4, np.float32)
    img.pixels.foreach_get(a)
    return a.reshape(img.size[1], img.size[0], 4)


def np_to_img(name, arr, noncolor, path):
    h, w = arr.shape[:2]
    im = bpy.data.images.get(name)
    if im is not None:
        bpy.data.images.remove(im)
    im = bpy.data.images.new(name, w, h, alpha=False)
    im.colorspace_settings.name = 'Non-Color' if noncolor else 'sRGB'
    rgba = np.ones((h, w, 4), np.float32)
    rgba[..., :3] = np.clip(arr[..., :3], 0, 1)
    im.pixels.foreach_set(rgba.ravel())
    im.filepath_raw = path
    im.file_format = 'PNG'
    im.save()
    return im


def bake_pass(ob, mats, mode, size, samples, noncolor):
    sc = bpy.context.scene
    img = bpy.data.images.new(f'bake_{ob.name}_{mode}', size, size, alpha=False, float_buffer=True)
    img.colorspace_settings.name = 'Non-Color'     # raw linear values; albedo is sRGB-encoded afterwards
    for m in mats:
        info = MATINFO[m.name]
        info['IMG'].image = img
        m.node_tree.nodes.active = info['IMG']
        set_bake_mode(m, mode)
    sc.cycles.samples = samples
    select_only(ob)
    t0 = time.time()
    with bpy.context.temp_override(active_object=ob, object=ob, selected_objects=[ob],
                                   selected_editable_objects=[ob]):
        if mode == 'normal':
            bpy.ops.object.bake(type='NORMAL', normal_space='TANGENT', margin=6, use_clear=True)
        else:
            bpy.ops.object.bake(type='EMIT', margin=6, use_clear=True)
    print(f'  baked {ob.name} {mode} {size}px in {time.time() - t0:.1f}s')
    arr = img_to_np(img)
    bpy.data.images.remove(img)
    return arr


def srgb(a):
    a = np.clip(a, 0, 1)
    return np.where(a <= 0.0031308, a * 12.92, 1.055 * np.power(a, 1 / 2.4) - 0.055)


def downsample(arr, f):
    if f == 1:
        return arr
    h, w = arr.shape[:2]
    return arr.reshape(h // f, f, w // f, f, -1).mean(axis=(1, 3))


def bake_group(ob, name, size=1024, ss=1, metal=True, orm=True, ao_mix=0.5, normal_size=None,
               samples=32, keep_uv=False, uv_margin=0.003, normal=True, orm_ds=1):
    """Unwrap `ob` (all procedural materials of one group), bake its passes and replace its materials
    by one final material `name` using the baked images. Returns that material."""
    mats = [m for m in ob.data.materials]
    if not keep_uv:
        uv_unwrap(ob, uv_margin)
    os.makedirs(TEXDIR, exist_ok=True)
    S = size * ss
    col = bake_pass(ob, mats, 'color', S, samples, False)[..., :3]
    ao = bake_pass(ob, mats, 'ao', S, max(samples, 32), True)[..., 0]
    rough = bake_pass(ob, mats, 'rough', S, samples, True)[..., 0]
    met = bake_pass(ob, mats, 'metal', S, samples, True)[..., 0] if metal else np.zeros_like(rough)
    col = col * (1 - ao_mix + ao_mix * ao[..., None])
    col = downsample(col, ss)
    ao_d, rough_d, met_d = downsample(ao[..., None], ss)[..., 0], downsample(rough[..., None], ss)[..., 0], \
        downsample(met[..., None], ss)[..., 0]
    # bake_pass returns linear floats; the albedo image is sRGB
    im_col = np_to_img(name + '_basecolor', srgb(col), False, TEXDIR + name + '_basecolor.png')
    im_orm = None
    if orm:
        im_orm = np_to_img(name + '_orm', downsample(np.stack([ao_d, rough_d, met_d], -1), orm_ds), True,
                           TEXDIR + name + '_orm.png')
    im_nor = None
    if normal:
        ns = normal_size or size
        for m in mats:
            pass
        nor = bake_pass(ob, mats, 'normal', ns * ss, samples, True)[..., :3]
        nor = downsample(nor, ss)
        # renormalise after filtering
        v = nor * 2 - 1
        v /= np.maximum(np.linalg.norm(v, axis=-1, keepdims=True), 1e-6)
        im_nor = np_to_img(name + '_normal', v * 0.5 + 0.5, True, TEXDIR + name + '_normal.png')
    fm = final_material(name, im_col, im_orm, im_nor, rough=float(np.median(rough_d)))
    ob.data.materials.clear()
    ob.data.materials.append(fm)
    return fm


def gltf_output_group():
    g = bpy.data.node_groups.get('glTF Material Output')
    if g is None:
        g = bpy.data.node_groups.new('glTF Material Output', 'ShaderNodeTree')
        g.interface.new_socket('Occlusion', in_out='INPUT', socket_type='NodeSocketFloat')
    return g


def final_material(name, im_col, im_orm=None, im_nor=None, rough=0.8, double_sided=False):
    m = new_mat(name)
    nt = m.node_tree
    nt.nodes.clear()
    L = nt.links.new
    out = nt.nodes.new('ShaderNodeOutputMaterial')
    b = nt.nodes.new('ShaderNodeBsdfPrincipled')
    L(b.outputs[0], out.inputs['Surface'])
    t = nt.nodes.new('ShaderNodeTexImage'); t.image = im_col
    L(t.outputs['Color'], b.inputs['Base Color'])
    b.inputs['Roughness'].default_value = rough
    b.inputs['Metallic'].default_value = 0.0
    if im_orm is not None:
        a = nt.nodes.new('ShaderNodeTexImage'); a.image = im_orm
        sep = nt.nodes.new('ShaderNodeSeparateColor')
        L(a.outputs['Color'], sep.inputs['Color'])
        L(sep.outputs['Green'], b.inputs['Roughness'])
        L(sep.outputs['Blue'], b.inputs['Metallic'])
        grp = nt.nodes.new('ShaderNodeGroup'); grp.node_tree = gltf_output_group()
        L(sep.outputs['Red'], grp.inputs['Occlusion'])
    if im_nor is not None:
        n = nt.nodes.new('ShaderNodeTexImage'); n.image = im_nor
        nm = nt.nodes.new('ShaderNodeNormalMap')
        L(n.outputs['Color'], nm.inputs['Color'])
        L(nm.outputs['Normal'], b.inputs['Normal'])
    m.use_backface_culling = not double_sided
    return m


# --------------------------------------------------------------------------
# export, compression
# --------------------------------------------------------------------------
def export_glb(objs, path, quality=80):
    sc = bpy.context.scene
    vl = bpy.context.view_layer
    for o in sc.objects:
        o.select_set(False)
    for o in objs:
        o.select_set(True)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=path, export_format='GLB', use_selection=True, export_apply=False, export_yup=True,
        export_texcoords=True, export_normals=True, export_tangents=False, export_materials='EXPORT',
        export_vertex_color='NONE', export_image_format='WEBP', export_image_quality=quality,
        export_cameras=False, export_lights=False, export_animations=False, export_extras=False)
    return os.path.getsize(path)


def gltfpack(src, dst):
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    cmd = [GLTFPACK, '-i', src, '-o', dst, '-cc', '-kn', '-km']
    r = subprocess.run(cmd, capture_output=True, text=True)
    print(' '.join(cmd))
    print(r.stdout[-2000:], r.stderr[-2000:])
    return os.path.getsize(dst) if os.path.exists(dst) else -1


# --------------------------------------------------------------------------
# procedural materials (baked; linear RGB)
# --------------------------------------------------------------------------
RUST_D = (0.038, 0.016, 0.007)
RUST_L = (0.15, 0.058, 0.02)
GRIME = (0.028, 0.024, 0.017)


def scale_col(c, f):
    return tuple(min(1.0, x * f) for x in c)


def sh_paint(name, base, fade, chip=1.0, rust=1.0, grime=1.0, primer=(0.16, 0.055, 0.03), gloss=0.5, slots=None):
    """Worn industrial enamel: mottled, chalky on top, chipped edges with primer and rust, rust streaks,
    grime in cavities and low down."""
    g = G(new_mat(name))
    lc = g.attr_vec('lc'); pid = g.attr_fac('pid')
    px, py, pz = g.sep(g.geo('Position'))
    nz = g.sep(g.geo('Normal'))[2]
    edge = g.mx(g.edge(0.005, 9), g.smooth(0.3, 0.8, g.convex(0.003, 2.5)))
    ao = g.ao(0.06)
    mott = g.noise(lc, 3.5, 5, 0.62)
    fine = g.noise(lc, 60, 4, 0.5)
    v = g.add(g.add(0.5, g.mul(g.sub(mott, 0.5), 1.3)), g.mul(g.sub(pid, 0.5), 0.5))
    col = g.mix(v, scale_col(base, 0.78), scale_col(base, 1.22))
    up = g.smooth(0.15, 0.95, nz)
    fade_f = g.clamp01(g.mul(up, g.add(0.25, g.mul(g.noise(lc, 7, 4, 0.6), 0.7))))
    col = g.mix(fade_f, col, fade)
    # chips: a noise field pushed up near edges; outer ring primer, core rusty steel
    cn = g.noise(lc, 26, 9, 0.68)
    flat = g.mul(g.smooth(0.60, 0.70, g.noise(lc, 9, 3, 0.5)), 0.12 * chip)
    cv = g.add(g.add(cn, g.mul(edge, 0.34 * chip)), flat)
    t = 0.78 - 0.07 * chip
    chip_o = g.smooth(t - 0.012, t - 0.004, cv)
    chip_i = g.smooth(t + 0.004, t + 0.02, cv)
    rn = g.noise(lc, 90, 5, 0.6)
    rustc = g.mix(g.smooth(0.35, 0.7, rn), RUST_D, RUST_L)
    steel_m = g.mul(chip_i, g.smooth(0.55, 0.62, g.noise(lc, 14, 3, 0.5)))
    core = g.mix(steel_m, rustc, (0.21, 0.205, 0.20))
    col = g.mix(g.mul(chip_o, 0.85), col, primer)
    col = g.mix(chip_i, col, core)
    # rust streaks running down from edges and fixings (world-vertical)
    sn = g.noise(g.vscale(g.geo('Position'), (34, 34, 1.6)), 1.0, 3, 0.5)
    side = g.smooth(0.85, 0.35, g.absf(nz))
    streak = g.mul(g.mul(g.smooth(0.57, 0.70, sn), side), 0.7 * rust)
    streak = g.mul(streak, g.smooth(0.35, 0.65, g.noise(lc, 2.2, 2, 0.5)))
    col = g.mix(streak, col, scale_col(RUST_L, 0.8))
    # grime: cavities, low down, plus oily smudges
    low = g.smooth(0.38, 0.12, pz)
    gr = g.add(g.mul(g.pow(g.one_minus(ao), 1.3), 1.1 * grime), g.mul(low, 0.45 * grime))
    gr = g.mul(gr, g.add(0.55, g.mul(g.noise(lc, 9, 4, 0.6), 0.9)))
    smudge = g.mul(g.smooth(0.66, 0.78, g.noise(lc, 5, 6, 0.7)), 0.5 * grime)
    grm = g.clamp01(g.add(gr, smudge))
    col = g.mix(grm, col, GRIME)
    col = g.mix(g.mul(fine, 0.08), col, (0.0, 0.0, 0.0))
    rough = g.add(g.lerp(fade_f, 1.0 - gloss * 0.8, 0.78), g.mul(g.sub(fine, 0.5), 0.12))
    rough = g.lerp(chip_o, rough, 0.6)
    rough = g.lerp(chip_i, rough, g.lerp(steel_m, 0.88, 0.38))
    rough = g.lerp(grm, rough, 0.72)
    metal = g.mul(steel_m, 0.95)
    height = g.add(g.mul(chip_o, -0.5), g.mul(chip_i, -0.7))
    height = g.add(height, g.mul(g.mul(chip_i, g.one_minus(steel_m)), g.mul(rn, 0.6)))
    height = g.add(height, g.mul(fine, 0.12))
    if slots is not None:
        sm = slots(g, lc)
        col = g.mix(sm, col, (0.006, 0.006, 0.006))
        rough = g.lerp(sm, rough, 0.95)
        height = g.add(height, g.mul(sm, -2.5))
    return g.finish(col, rough, metal, height, 0.0018, ao)


def sh_alu(name, base=(0.19, 0.185, 0.17), dirt=1.4):
    """Cast aluminium: sand-cast grain, dark oily grime in the fins and creases, dust on top."""
    g = G(new_mat(name))
    lc = g.attr_vec('lc')
    px, py, pz = g.sep(g.geo('Position'))
    nz = g.sep(g.geo('Normal'))[2]
    ao = g.ao(0.04)
    edge = g.mx(g.edge(0.003, 8), g.smooth(0.3, 0.8, g.convex(0.003, 2.5)))
    mott = g.noise(lc, 6, 5, 0.6)
    grain = g.noise(lc, 420, 2, 0.5)
    col = g.mix(mott, scale_col(base, 0.75), scale_col(base, 1.15))
    col = g.mix(g.mul(edge, 0.5), col, scale_col(base, 1.45))
    oil = g.add(g.mul(g.pow(g.one_minus(ao), 1.1), 1.4 * dirt),
                g.mul(g.smooth(0.6, 0.75, g.noise(g.vscale(g.geo('Position'), (30, 30, 2.5)), 1, 3, 0.5)), 0.6 * dirt))
    oil = g.clamp01(g.mul(oil, g.add(0.5, g.noise(lc, 12, 4, 0.6))))
    col = g.mix(oil, col, (0.018, 0.015, 0.011))
    dust = g.mul(g.smooth(0.4, 0.95, nz), 0.35)
    col = g.mix(dust, col, (0.22, 0.20, 0.17))
    rough = g.lerp(oil, g.add(0.55, g.mul(grain, 0.2)), 0.45)
    rough = g.lerp(dust, rough, 0.85)
    metal = g.lerp(g.add(oil, dust), 0.75, 0.15)
    height = g.add(g.mul(grain, 0.25), g.mul(mott, 0.2))
    return g.finish(col, rough, metal, height, 0.0012, ao)


def sh_steel(name, base=(0.34, 0.33, 0.31), rust=0.6, rough0=0.42, metal0=0.9):
    """Plated or bare steel hardware: dull, rust spots, grime in cavities."""
    g = G(new_mat(name))
    lc = g.attr_vec('lc')
    ao = g.ao(0.03)
    mott = g.noise(lc, 30, 5, 0.6)
    rn = g.noise(lc, 70, 6, 0.65)
    rm = g.mul(g.smooth(0.62 - 0.12 * rust, 0.70 - 0.12 * rust, rn), 1.0)
    col = g.mix(mott, scale_col(base, 0.7), scale_col(base, 1.1))
    col = g.mix(rm, col, g.mix(g.noise(lc, 200, 3, 0.5), RUST_D, RUST_L))
    gr = g.clamp01(g.mul(g.one_minus(ao), 1.2))
    col = g.mix(gr, col, GRIME)
    rough = g.lerp(rm, g.add(rough0, g.mul(mott, 0.15)), 0.9)
    metal = g.lerp(g.add(rm, gr), metal0, 0.05)
    height = g.add(g.mul(rm, g.mul(rn, 0.8)), g.mul(mott, 0.1))
    return g.finish(col, rough, metal, height, 0.0009, ao)


def sh_muffler(name):
    """Heat-resistant black paint burnt to rust brown."""
    g = G(new_mat(name))
    lc = g.attr_vec('lc')
    ao = g.ao(0.04)
    n1 = g.noise(lc, 8, 6, 0.65)
    n2 = g.noise(lc, 60, 5, 0.6)
    burnt = g.smooth(0.42, 0.62, g.add(n1, g.mul(n2, 0.25)))
    col = g.mix(burnt, (0.022, 0.021, 0.02), g.mix(n2, RUST_D, (0.16, 0.06, 0.02)))
    col = g.mix(g.mul(g.smooth(0.65, 0.8, n2), 0.6), col, (0.09, 0.085, 0.08))   # ash spots
    col = g.mix(g.clamp01(g.mul(g.one_minus(ao), 1.2)), col, (0.01, 0.009, 0.008))
    rough = g.lerp(burnt, 0.72, 0.92)
    height = g.add(g.mul(burnt, g.mul(n2, 0.7)), g.mul(n1, 0.1))
    return g.finish(col, rough, g.lerp(burnt, 0.25, 0.05), height, 0.0015, ao)


def sh_shield(name, z0, z1, a0, a1, R, pitch=0.016, hole=0.0055):
    """Perforated heat shield (a sheet swept about local Z between angles a0..a1, z0..z1)."""
    g = G(new_mat(name))
    lc = g.attr_vec('lc')
    x, y, z = g.sep(lc)
    ang = g.math('ARCTAN2', y, x)
    u = g.div(z, pitch)
    v = g.div(g.mul(ang, R), pitch * 0.866)
    row = g.math('FLOOR', v)
    stag = g.mul(g.math('MODULO', row, 2.0), 0.5)
    fu = g.sub(g.frac(g.add(u, stag)), 0.5)
    fv = g.sub(g.frac(v), 0.5)
    d = g.math('SQRT', g.add(g.mul(fu, fu), g.mul(g.mul(fv, 0.866), g.mul(fv, 0.866))))
    hole_m = g.smooth(hole / pitch + 0.03, hole / pitch - 0.03, d)
    inside = g.mul(g.mul(g.smooth(z0 + 0.012, z0 + 0.018, z), g.smooth(z1 - 0.012, z1 - 0.018, z)),
                   g.mul(g.smooth(a0 + 0.10, a0 + 0.16, ang), g.smooth(a1 - 0.10, a1 - 0.16, ang)))
    hole_m = g.mul(hole_m, inside)
    ao = g.ao(0.03)
    n1 = g.noise(lc, 10, 5, 0.6)
    heat = g.smooth(0.45, 0.7, n1)
    col = g.mix(n1, (0.20, 0.195, 0.18), (0.30, 0.29, 0.27))
    col = g.mix(heat, col, g.mix(g.noise(lc, 25, 3, 0.5), (0.16, 0.10, 0.05), (0.10, 0.08, 0.10)))
    col = g.mix(g.mul(g.smooth(0.6, 0.72, g.noise(lc, 40, 6, 0.6)), 0.8), col, RUST_L)
    col = g.mix(g.clamp01(g.mul(g.one_minus(ao), 1.3)), col, GRIME)
    col = g.mix(hole_m, col, (0.004, 0.004, 0.004))
    rough = g.lerp(hole_m, g.lerp(heat, 0.5, 0.7), 1.0)
    metal = g.lerp(hole_m, g.lerp(heat, 0.75, 0.4), 0.0)
    height = g.mul(hole_m, -1.0)
    return g.finish(col, rough, metal, height, 0.003, ao)


def sh_rubber(name, base=(0.022, 0.022, 0.022)):
    g = G(new_mat(name))
    lc = g.attr_vec('lc')
    nz = g.sep(g.geo('Normal'))[2]
    ao = g.ao(0.03)
    n = g.noise(lc, 40, 5, 0.6)
    col = g.mix(n, scale_col(base, 0.8), scale_col(base, 1.4))
    dust = g.mul(g.smooth(0.3, 0.95, nz), g.add(0.15, g.mul(g.noise(lc, 8, 3, 0.5), 0.35)))
    col = g.mix(dust, col, (0.12, 0.115, 0.105))
    col = g.mix(g.clamp01(g.one_minus(ao)), col, (0.008, 0.008, 0.008))
    rough = g.lerp(dust, g.add(0.72, g.mul(n, 0.15)), 0.92)
    return g.finish(col, rough, 0.0, g.mul(n, 0.3), 0.0008, ao)


def sh_plastic(name, base=(0.025, 0.025, 0.026), scuff=1.0):
    g = G(new_mat(name))
    lc = g.attr_vec('lc')
    ao = g.ao(0.02)
    edge = g.edge(0.002, 8)
    n = g.noise(lc, 50, 5, 0.6)
    sc = g.mul(g.smooth(0.55, 0.75, g.noise(g.vscale(lc, (180, 30, 30)), 1, 3, 0.5)), 0.6 * scuff)
    col = g.mix(n, scale_col(base, 0.8), scale_col(base, 1.3))
    col = g.mix(g.clamp01(g.add(sc, g.mul(edge, 0.5))), col, scale_col(base, 3.5))
    col = g.mix(g.clamp01(g.one_minus(ao)), col, scale_col(base, 0.4))
    rough = g.lerp(sc, 0.42, 0.65)
    return g.finish(col, rough, 0.0, g.mul(n, 0.1), 0.0002, ao)


def sh_simple(name, base, rough=0.5, metal=0.0, var=0.2, scale=40):
    g = G(new_mat(name))
    lc = g.attr_vec('lc')
    ao = g.ao(0.02)
    n = g.noise(lc, scale, 4, 0.6)
    col = g.mix(n, scale_col(base, 1 - var), scale_col(base, 1 + var))
    col = g.mix(g.clamp01(g.one_minus(ao)), col, scale_col(base, 0.3))
    return g.finish(col, g.add(rough, g.mul(g.sub(n, 0.5), 0.1)), metal, g.mul(n, 0.1), 0.0002, ao)


def sh_outlet(name, R):
    """Twist-lock receptacle face: black plastic with three curved slots and a centre ring (local XY)."""
    g = G(new_mat(name))
    lc = g.attr_vec('lc')
    x, y, z = g.sep(lc)
    r = g.math('SQRT', g.add(g.mul(x, x), g.mul(y, y)))
    a = g.math('ARCTAN2', y, x)
    band = g.smooth(0.09 * R, 0.05 * R, g.absf(g.sub(r, 0.62 * R)))
    seg = g.smooth(0.25, 0.5, g.sin(g.mul(g.add(a, 0.3), 3.0)))
    slot = g.mul(g.mul(band, seg), g.smooth(0.0, 0.001, z))
    ao = g.ao(0.01)
    col = g.mix(slot, (0.03, 0.03, 0.03), (0.002, 0.002, 0.002))
    col = g.mix(g.clamp01(g.one_minus(ao)), col, (0.005, 0.005, 0.005))
    return g.finish(col, g.lerp(slot, 0.45, 0.9), 0.0, g.mul(slot, -1.0), 0.0015, ao)


def sh_gauge(name, R):
    """Float gauge dial: cream face, dark rim ring and a red low band (no text)."""
    g = G(new_mat(name))
    lc = g.attr_vec('lc')
    x, y, z = g.sep(lc)
    r = g.math('SQRT', g.add(g.mul(x, x), g.mul(y, y)))
    a = g.math('ARCTAN2', y, x)
    ring = g.smooth(0.05 * R, 0.02 * R, g.absf(g.sub(r, 0.78 * R)))
    red = g.mul(g.smooth(0.06 * R, 0.03 * R, g.absf(g.sub(r, 0.70 * R))), g.smooth(2.0, 2.3, a))
    ticks = g.mul(g.smooth(0.1 * R, 0.05 * R, g.absf(g.sub(r, 0.86 * R))),
                  g.smooth(0.85, 0.95, g.sin(g.mul(a, 9.0))))
    col = g.mix(g.noise(lc, 300, 2, 0.5), (0.42, 0.40, 0.31), (0.50, 0.47, 0.37))
    col = g.mix(g.clamp01(g.add(ring, ticks)), col, (0.02, 0.02, 0.02))
    col = g.mix(red, col, (0.35, 0.02, 0.01))
    col = g.mix(g.smooth(0.9 * R, 0.97 * R, r), col, (0.12, 0.12, 0.11))
    return g.finish(col, 0.25, 0.0, None, 0.0, None)


def sh_wood(name, kind='weathered', ring_freq=85.0, pith=(-0.12, 0.05)):
    """Sawn softwood; the part's local X runs along the grain. kind='weathered' (outdoor, silvered,
    checked) or 'aged' (interior, honey-brown darkened by smoke and hands, hand-planed facets)."""
    g = G(new_mat(name))
    lc = g.attr_vec('lc'); pid = g.attr_fac('pid')
    x, y, z = g.sep(lc)
    px, py, pz = g.sep(g.geo('Position'))
    nz = g.sep(g.geo('Normal'))[2]
    ao = g.ao(0.05)
    edge = g.edge(0.004, 8)
    off = g.mul(pid, 0.3)
    warp = g.mul(g.sub(g.noise(g.vscale(lc, (1.3, 5, 5)), 1, 3, 0.5), 0.5), 0.05)
    dy, dz = g.sub(g.add(y, off), pith[0]), g.sub(z, pith[1])
    d = g.add(g.math('SQRT', g.add(g.mul(dy, dy), g.mul(dz, dz))), warp)
    rings = g.frac(g.mul(d, ring_freq))
    late = g.smooth(0.72, 0.96, rings)
    fibre = g.noise(g.vscale(lc, (4, 160, 160)), 1, 4, 0.6)
    mott = g.noise(lc, 3, 4, 0.6)
    knot_d = g.voronoi(g.vscale(g.add(lc, g.comb(off, 0, 0)), (6, 18, 18)), 1.0)
    knot = g.mul(g.smooth(0.12, 0.05, knot_d), g.smooth(0.55, 0.65, g.noise(lc, 1.5, 1, 0.5)))
    if kind == 'weathered':
        brown = (0.10, 0.065, 0.035)
        grey = g.mix(mott, (0.15, 0.135, 0.11), (0.27, 0.255, 0.22))
        expo = g.clamp01(g.add(g.mul(ao, 1.2), g.mul(g.smooth(-0.2, 0.9, nz), 0.4)))
        col = g.mix(g.mul(expo, 0.85), brown, grey)
        col = g.mix(g.mul(late, 0.45), col, (0.06, 0.05, 0.04))
        col = g.mix(g.mul(fibre, 0.3), col, (0.33, 0.31, 0.28))
        chk_n = g.noise(g.vscale(lc, (1.0, 22, 22)), 1, 3, 0.5)
        check = g.mul(g.smooth(0.010, 0.0, g.absf(g.sub(chk_n, 0.5))), g.smooth(0.45, 0.6, g.noise(lc, 2, 2, 0.5)))
        col = g.mix(check, col, (0.015, 0.012, 0.01))
        col = g.mix(g.mul(knot, 0.8), col, (0.05, 0.035, 0.022))
        wet = g.mul(g.smooth(0.07, 0.0, pz), 0.6)
        col = g.mix(wet, col, (0.04, 0.032, 0.025))
        col = g.mix(g.clamp01(g.mul(g.one_minus(ao), 1.1)), col, (0.02, 0.017, 0.013))
        rough = g.add(0.86, g.mul(fibre, 0.1))
        height = g.add(g.add(g.mul(late, 0.6), g.mul(fibre, 0.5)), g.mul(check, -2.5))
        return g.finish(col, rough, 0.0, height, 0.0025, ao)
    # aged interior timber
    honey = g.mix(g.add(g.mul(mott, 0.7), g.mul(pid, 0.3)), (0.095, 0.048, 0.02), (0.18, 0.095, 0.04))
    col = g.mix(g.mul(late, 0.55), honey, (0.10, 0.045, 0.018))
    col = g.mix(g.mul(fibre, 0.2), col, (0.22, 0.13, 0.06))
    col = g.mix(g.mul(knot, 0.9), col, (0.06, 0.028, 0.012))
    facet = g.noise(g.vscale(lc, (2.5, 14, 14)), 1, 2, 0.4)
    smoke = g.clamp01(g.add(g.mul(g.one_minus(ao), 1.3), g.mul(g.smooth(0.3, 0.9, pz), 0.25)))
    col = g.mix(smoke, col, (0.045, 0.025, 0.012))
    handled = g.mul(g.mul(edge, g.smooth(0.3, 0.9, nz)), 0.6)
    col = g.mix(handled, col, (0.07, 0.035, 0.015))
    scuff = g.mul(g.smooth(0.7, 0.8, g.noise(g.vscale(lc, (8, 40, 40)), 1, 3, 0.5)), g.smooth(0.28, 0.1, pz))
    col = g.mix(g.mul(scuff, 0.4), col, (0.26, 0.17, 0.09))
    rough = g.lerp(handled, g.add(0.62, g.mul(fibre, 0.15)), 0.42)
    height = g.add(g.add(g.mul(late, 0.45), g.mul(fibre, 0.35)), g.mul(facet, 0.9))
    return g.finish(col, rough, 0.0, height, 0.0008, ao)


def sh_galv(name):
    """Weathered galvanised corrugated steel: zinc mottling, white rust, rust patches and streaks running
    along the corrugations (local Y), rust along the sheet ends and around the screws."""
    g = G(new_mat(name))
    lc = g.attr_vec('lc')
    x, y, z = g.sep(lc)
    nz = g.sep(g.geo('Normal'))[2]
    ao = g.ao(0.05)
    mott = g.noise(lc, 4, 6, 0.65)
    spang = g.voronoi(g.vscale(lc, 1.0), 45.0, out='Color')
    sp = g.sep(spang)[0]
    zinc = g.mix(g.add(g.mul(mott, 0.7), g.mul(sp, 0.3)), (0.20, 0.20, 0.195), (0.36, 0.36, 0.35))
    wrust = g.mul(g.smooth(0.55, 0.7, g.noise(lc, 7, 6, 0.65)), 0.8)
    col = g.mix(wrust, zinc, (0.42, 0.42, 0.40))
    ends = g.add(g.smooth(0.78, 0.98, g.absf(y)), g.smooth(0.82, 0.95, g.absf(x)))
    st = g.noise(g.vscale(lc, (26, 1.2, 26)), 1, 4, 0.55)
    streak = g.mul(g.smooth(0.55, 0.72, st), g.smooth(0.35, 0.7, g.noise(lc, 1.6, 2, 0.5)))
    patches = g.smooth(0.6, 0.68, g.add(g.noise(lc, 3.5, 7, 0.7), g.mul(ends, 0.25)))
    rust = g.clamp01(g.add(g.add(patches, g.mul(streak, 0.8)), g.mul(ends, g.noise(lc, 12, 5, 0.6))))
    under = g.smooth(0.0, -0.5, nz)
    rust = g.mul(rust, g.lerp(under, 1.0, 0.35))
    rcol = g.mix(g.noise(lc, 50, 5, 0.6), RUST_D, RUST_L)
    col = g.mix(rust, col, rcol)
    dirt = g.mul(g.smooth(0.5, 0.75, g.noise(g.vscale(lc, (40, 2, 40)), 1, 3, 0.5)), 0.5)
    col = g.mix(dirt, col, (0.05, 0.045, 0.035))
    col = g.mix(g.mul(under, 0.5), col, (0.09, 0.09, 0.085))
    col = g.mix(g.clamp01(g.mul(g.one_minus(ao), 1.1)), col, GRIME)
    rough = g.lerp(rust, g.lerp(wrust, 0.42, 0.7), 0.9)
    metal = g.lerp(rust, g.lerp(wrust, 0.85, 0.3), 0.05)
    height = g.mul(rust, g.mul(g.noise(lc, 120, 4, 0.6), 0.8))
    return g.finish(col, rough, metal, height, 0.0015, ao)


# ==========================================================================
# MODEL 1: station standby generator on a timber skid
# ==========================================================================
SK_X, SK_W, SK_H, SK_L2 = 0.40, 0.09, 0.12, 0.72    # runners: centre x, width, height, half length
BOARD_T = 0.032
BOARD_TOP = SK_H + BOARD_T                            # 0.152
TR = 0.016                                            # frame tube radius
FX, FY, FR = 0.30, 0.50, 0.075                        # frame half width / half length / bend radius
ZB = BOARD_TOP + TR                                   # frame bottom tube centre (0.168)
ZT = ZB + 0.60                                        # frame top tube centre (0.768)
CROSS_Y = 0.41
CH_TOP = ZB + 0.025                                   # top of the base channels (0.193)
MOUNT_TOP = CH_TOP + 0.032                            # top of the rubber mounts (0.225)
AX, AZ = 0.10, 0.40                                   # crank / alternator axis
FRONT = -1                                            # the front (panel, pull start) faces -Y


def gen_materials():
    M = {}
    M['paint'] = sh_paint('g_paint_olive', (0.072, 0.082, 0.044), (0.16, 0.162, 0.115))
    M['paint_y'] = sh_paint('g_paint_mustard', (0.25, 0.175, 0.045), (0.30, 0.26, 0.16), chip=1.2)
    M['panel'] = sh_paint('g_paint_panel', (0.032, 0.034, 0.033), (0.07, 0.07, 0.066), chip=0.7,
                          rust=0.4, primer=(0.18, 0.18, 0.17), gloss=0.6)
    def recoil_slots(g, lc):
        x, y, z = g.sep(lc)
        r = g.math('SQRT', g.add(g.mul(x, x), g.mul(y, y)))
        a = g.math('ARCTAN2', y, x)
        band = g.mul(g.smooth(0.052, 0.056, r), g.smooth(0.088, 0.084, r))
        spokes = g.smooth(0.25, 0.45, g.sin(g.mul(a, 18.0)))
        return g.mul(band, spokes)
    M['recoil'] = sh_paint('g_paint_recoil', (0.25, 0.175, 0.045), (0.30, 0.26, 0.16), chip=1.2,
                           slots=recoil_slots)
    M['bell'] = sh_paint('g_paint_bell', (0.03, 0.03, 0.03), (0.06, 0.06, 0.058), chip=0.9, rust=0.5,
                         primer=(0.30, 0.29, 0.27))
    M['alu'] = sh_alu('g_alu')
    M['steel'] = sh_steel('g_steel')
    M['zinc'] = sh_steel('g_zinc', (0.40, 0.40, 0.38), rust=0.35, rough0=0.5, metal0=0.85)
    M['muffler'] = sh_muffler('g_muffler')
    M['shield'] = sh_shield('g_shield', 0.025, 0.245, -75 * D2R, 75 * D2R, 0.068)
    M['rubber'] = sh_rubber('g_rubber')
    M['cable'] = sh_rubber('g_cable', (0.016, 0.016, 0.017))
    M['plastic'] = sh_plastic('g_plastic')
    M['rope'] = sh_simple('g_rope', (0.36, 0.32, 0.22), 0.9, var=0.3, scale=300)
    M['brass'] = sh_steel('g_brass', (0.36, 0.22, 0.07), rust=0.15, rough0=0.38, metal0=1.0)
    M['label'] = sh_simple('g_label', (0.16, 0.16, 0.15), 0.55, 0.5, var=0.45, scale=25)
    M['gauge'] = sh_gauge('g_gauge', 0.022)
    M['glass'] = sh_simple('g_glass', (0.006, 0.008, 0.008), 0.08, var=0.1)
    M['outlet'] = sh_outlet('g_outlet', 0.021)
    M['outlet_s'] = sh_outlet('g_outlet_s', 0.017)
    M['wood'] = sh_wood('g_wood', 'weathered')
    return M


def hexbolt(name, loc, axis, M, r=0.0065, h=0.005, mat='steel', washer=True, group='metal'):
    """Hex bolt head (with a washer) whose underside sits at `loc`, pointing along `axis`."""
    F = frame(loc, z=axis)
    out = []
    if washer:
        out.append(part(name + '_w', bm_cyl(r * 1.55, 0.0012, 8, center=False), F, M[mat], group, sharp=40))
        F = F @ Matrix.Translation((0, 0, 0.0012))
    bm, _ = bm_lathe([(0, 0), (r, 0), (r, h * 0.8), (r * 0.82, h), (0, h)], 6, a0=math.pi / 6)
    out.append(part(name, bm, F, M[mat], group, sharp=40, wn=True))
    return out


def dome(name, loc, axis, M, r=0.01, h=0.006, mat='steel', segs=10, group='metal'):
    prof = [(0, 0), (r, 0), (r, h * 0.25), (r * 0.72, h * 0.8), (0, h)]
    bm, _ = bm_lathe(prof, segs)
    return part(name, bm, frame(loc, z=axis), M[mat], group, sharp=50)


def build_skid(M):
    # runners: outline in (length, height), extruded across X; local X runs along the grain
    out = [(-0.58, 0.0), (0.58, 0.0), (SK_L2, 0.068), (SK_L2, SK_H), (-SK_L2, SK_H), (-SK_L2, 0.068)]
    for s in (-1, 1):
        bm = bm_prism(out, SK_W)
        F = frame((s * SK_X - SK_W / 2, 0, 0), z=(1, 0, 0), x=(0, 1, 0))
        part(f'runner{s}', bm, F, M['wood'], 'wood', bevel=0.006, segs=2, angle=30, bevel_angle=20)
    rng = random.Random(4)
    for i, by in enumerate((-0.60, -0.31, 0.0, 0.31, 0.60)):
        L = 1.04 + rng.uniform(-0.02, 0.02)
        bm = bm_box(L, 0.14 + rng.uniform(-0.006, 0.006), BOARD_T)
        rz = rng.uniform(-0.8, 0.8)
        part(f'board{i}', bm, frame((rng.uniform(-0.01, 0.01), by, SK_H + BOARD_T / 2), (0, 0, rz)),
             M['wood'], 'wood', bevel=0.004, segs=2)
        for s in (-1, 1):
            for dy in ((-0.035,) if (i + s) % 2 else (0.035,)):
                dome(f'cbolt{i}{s}{dy}', (s * SK_X + rng.uniform(-0.01, 0.01), by + dy, BOARD_TOP - 0.0005),
                     (0, 0, 1), M, 0.011, 0.0065, 'steel', 8)
    # tow eye bolts in the front ends of the runners
    for s in (-1, 1):
        x = s * SK_X
        part(f'eyew{s}', bm_cyl(0.017, 0.003, 12, center=False), frame((x, -SK_L2, 0.094), z=(0, -1, 0)),
             M['steel'], 'metal', sharp=40)
        part(f'eyen{s}', bm_cyl(0.0105, 0.009, 6, center=False), frame((x, -SK_L2 - 0.003, 0.094), z=(0, -1, 0)),
             M['steel'], 'metal', sharp=40)
        part(f'eyes{s}', bm_cyl(0.0058, 0.025, 8, center=False), frame((x, -SK_L2 - 0.005, 0.094), z=(0, -1, 0)),
             M['steel'], 'metal', sharp=40)
        ring = [(x, -SK_L2 - 0.047 + 0.018 * math.cos(t), 0.094 + 0.018 * math.sin(t))
                for t in np.linspace(0, 2 * math.pi, 11)[:-1]]
        part(f'eye{s}', bm_tube(ring, 0.0058, 6, closed=True), Matrix(), M['steel'], 'metal', sharp=60)


def build_frame(M):
    for s in (-1, 1):
        x = s * FX
        pts = [(x, 0, ZB), (x, FY, ZB), (x, FY, ZT), (x, -FY, ZT), (x, -FY, ZB), (x, 0, ZB)]
        path = rounded_path(pts, FR, 4)[:-1]
        part(f'loop{s}', bm_tube(path, TR, 10, closed=True), Matrix(), M['paint'], 'metal', sharp=50)
        # lifting eye plate on the top tube
        c = 0.045
        outer = [(0, -c), (0.034, -c)] + [(0.025 * math.cos(t), 0.025 * math.sin(t))
                                          for t in np.linspace(0, math.pi, 5)] + [(-0.034, -c)]
        angs = [-90, -50] + list(np.linspace(0, 180, 5)) + [230]
        inner = [(0.011 * math.cos(a * D2R), 0.011 * math.sin(a * D2R)) for a in angs]
        bm = bm_ring_plate(outer, inner, 0.008)
        F = frame((x - 0.004, 0, ZT + c), z=(1, 0, 0), x=(0, 1, 0))
        part(f'lifteye{s}', bm, F, M['paint'], 'metal', angle=50)
        # flat bar uprights that carry the control panel
    for y in (-CROSS_Y, CROSS_Y):
        for z in (ZB, ZT):
            part(f'cross{y}{z}', bm_cyl(TR, 2 * FX, 12, caps=False), frame((0, y, z), z=(1, 0, 0)),
                 M['paint'], 'metal', sharp=50)
    # base channels (hat section) carrying the engine and alternator mounts
    prof = [(-0.025, 0), (-0.021, 0), (-0.021, 0.021), (0.021, 0.021), (0.021, 0), (0.025, 0), (0.025, 0.025),
            (-0.025, 0.025)]
    for i, cy in enumerate((-0.22, 0.30)):
        bm = bm_prism(prof, 2 * FX)
        part(f'channel{i}', bm, frame((-FX, cy, CH_TOP - 0.025), z=(1, 0, 0), x=(0, 1, 0)), M['paint'], 'metal',
             bevel=0.0012, segs=1, angle=50)
    # tank supports: angles across the top tubes
    lang = [(-0.018, 0), (0.018, 0), (0.018, -0.004), (-0.014, -0.004), (-0.014, -0.028), (-0.018, -0.028)]
    for i, ty in enumerate((-0.25, 0.25)):
        bm = bm_prism(lang if ty < 0 else [(-a, b) for a, b in reversed(lang)], 2 * FX + 0.03)
        part(f'tankangle{i}', bm, frame((-FX - 0.015, ty, ZT + TR + 0.004), z=(1, 0, 0), x=(0, 1, 0)),
             M['paint'], 'metal', bevel=0.001, segs=1, angle=50)
        for x in (-0.15, 0.15):
            part(f'tankpad{i}{x}', bm_box(0.10, 0.03, 0.006), frame((x, ty, ZT + TR + 0.007)), M['rubber'],
                 'metal')
    # panel uprights
    for x in (-0.289, -0.071):
        part(f'upright{x}', bm_box(0.006, 0.035, ZT - ZB), frame((x, -0.39, (ZB + ZT) / 2)), M['paint'], 'metal',
             bevel=0.0012, segs=1)
    # saddle clamps holding the frame to the cross boards
    for s in (-1, 1):
        for cy in (-0.31, 0.31):
            x = s * FX
            zb = BOARD_TOP + 0.0015
            rr = TR + 0.0035
            pts = [(x + 0.045, cy, zb), (x + rr, cy, zb), (x + rr, cy, ZB)]
            pts += [(x + rr * math.cos(t), cy, ZB + rr * math.sin(t)) for t in np.linspace(0, math.pi, 6)[1:-1]]
            pts += [(x - rr, cy, ZB), (x - rr, cy, zb), (x - 0.045, cy, zb)]
            path = rounded_path(pts, 0.003, 1)
            part(f'clamp{s}{cy}', bm_tube(path, 0, flat=(0.026, 0.003)), Matrix(), M['zinc'], 'metal', sharp=50)
            for dx in (-0.034, 0.034):
                hexbolt(f'clampb{s}{cy}{dx}', (x + dx, cy, zb + 0.0015), (0, 0, 1), M, 0.0058, 0.0045, 'zinc', washer=False)


def build_mounts(M):
    pts = [(AX - 0.13, -0.22), (AX + 0.13, -0.22), (AX - 0.08, 0.30), (AX + 0.08, 0.30)]
    for i, (x, y) in enumerate(pts):
        z = CH_TOP
        part(f'mw{i}a', bm_cyl(0.021, 0.003, 10, center=False), frame((x, y, z)), M['zinc'], 'metal', sharp=40)
        prof = [(0, 0), (0.0175, 0), (0.0197, 0.009), (0.0197, 0.017), (0.0175, 0.026), (0, 0.026)]
        bm, _ = bm_lathe(prof, 10)
        part(f'mount{i}', bm, frame((x, y, z + 0.003)), M['rubber'], 'metal', sharp=40)



def gen_points():
    """Engine reference frames shared by several builders."""
    d = Vector((-math.sin(20 * D2R), 0, math.cos(20 * D2R)))
    C0 = Vector((AX + 0.01, -0.17, 0.49))
    CF = frame(C0, z=d, x=(1, 0, 0))
    return CF


def build_engine(M):
    # crankcase with feet, cover seam, filler and drain
    cc = bm_box(0.29, 0.29, 0.255)
    part('crankcase', cc, frame((AX, -0.165, 0.3725)), M['alu'], 'metal', bevel=0.024, segs=3)
    part('ccseam', bm_box(0.302, 0.007, 0.267), frame((AX, -0.255, 0.3725)), M['alu'], 'metal', bevel=0.004, segs=2)
    for k, ry in enumerate((-0.21, -0.15, -0.09)):
        part(f'ccrib{k}', bm_box(0.012, 0.008, 0.16), frame((AX + 0.149, ry, 0.36)), M['alu'], 'metal',
             bevel=0.002, segs=1)
    part('ccsump', bm_box(0.27, 0.27, 0.03), frame((AX, -0.165, 0.258)), M['alu'], 'metal', bevel=0.008, segs=2)
    part('ccfeet', bm_box(0.34, 0.045, 0.02), frame((AX, -0.22, 0.235)), M['alu'], 'metal', bevel=0.005, segs=2)
    for x in (AX - 0.13, AX + 0.13):
        hexbolt(f'footb{x}', (x, -0.22, 0.245), (0, 0, 1), M, 0.0075, 0.006)
    dirv = Vector((-0.55, -0.55, 0.63)).normalized()
    base = Vector((AX - 0.135, -0.30, 0.29))
    part('oilboss', bm_cyl(0.015, 0.03, 12, center=False), frame(base - dirv * 0.012, z=dirv), M['alu'], 'metal',
         sharp=40)
    bm, _ = bm_lathe([(0, 0), (0.019, 0), (0.019, 0.016), (0.016, 0.022), (0.0, 0.023)], 12)
    part('oilcap', bm, frame(base + dirv * 0.018, z=dirv), M['plastic'], 'metal', sharp=40)
    hexbolt('drain', (AX + 0.08, -0.31, 0.27), (0, -1, 0), M, 0.007, 0.006, washer=False)

    # cylinder barrel with fins, head with bigger fins, valve cover, spark plug
    CF = gen_points()
    prof = [(0, -0.01), (0.06, -0.01), (0.06, 0.004)]
    z = 0.010
    for i in range(8):
        prof += [(0.047, z), (0.083, z + 0.0012), (0.083, z + 0.0044), (0.047, z + 0.0058)]
        z += 0.0142
    prof += [(0.052, z), (0.075, z + 0.002)]
    hz = z + 0.004
    for i in range(3):
        prof += [(0.075, hz), (0.093, hz + 0.0015), (0.093, hz + 0.0058), (0.075, hz + 0.0075)]
        hz += 0.016
    prof += [(0.072, hz + 0.004), (0.065, hz + 0.008), (0, hz + 0.008)]
    bm, _ = bm_lathe(prof, 14, n=3.4, sx=1.0, sy=1.08)
    part('cylinder', bm, CF, M['alu'], 'metal', sharp=60)
    ztop = hz + 0.008
    part('valvecover', bm_box(0.105, 0.13, 0.03), CF @ Matrix.Translation((0, 0, ztop + 0.014)), M['bell'],
         'metal', bevel=0.011, segs=3)
    for dx in (-0.038, 0.038):
        for dy in (-0.05, 0.05):
            hexbolt(f'vcb{dx}{dy}', CF @ Vector((dx, dy, ztop + 0.029)), CF.to_3x3() @ Vector((0, 0, 1)), M,
                    0.005, 0.004, washer=False)
    R3 = CF.to_3x3()
    # spark plug on the upper left of the head, boot and lead
    pl = CF @ Vector((-0.06, 0.02, ztop - 0.012))
    pd = (R3 @ Vector((-1, 0, 0.9))).normalized()
    part('plughex', bm_cyl(0.0105, 0.012, 6, center=False), frame(pl, z=pd), M['steel'], 'metal', sharp=40)
    bm, _ = bm_lathe([(0, 0), (0.0095, 0), (0.0098, 0.03), (0.0085, 0.042), (0.006, 0.05), (0.0, 0.05)], 10)
    part('plugboot', bm, frame(pl + pd * 0.011, z=pd), M['rubber'], 'metal', sharp=40)
    lead = [pl + pd * 0.055, pl + pd * 0.075 + Vector((0, -0.02, 0.01)), Vector((AX - 0.10, -0.29, 0.66)),
            Vector((AX - 0.08, -0.31, 0.62))]
    part('plugLead', bm_tube(rounded_path(lead, 0.02, 4), 0.0035, 8), Matrix(), M['rubber'], 'metal', sharp=60)

    # cylinder cowl (sheet steel) on the left of the barrel
    cprof = [(0.098, 0.0), (0.098, 0.128), (0.086, 0.14), (0.083, 0.136), (0.095, 0.125), (0.095, 0.0), (0.098, 0.0)]
    bm, _ = bm_lathe(cprof, 16, n=3.4, sx=1.0, sy=1.08, a0=100 * D2R, a1=272 * D2R)
    part('cowl', bm, CF, M['paint_y'], 'metal', sharp=45)

    # blower housing (front cover over the flywheel and the cylinder)
    cx, cz, r = AX, AZ, 0.158
    arc1 = [(cx + r * math.cos(a * D2R), cz + r * math.sin(a * D2R)) for a in np.linspace(-90, 58, 12)]
    lobe = [(0.142, 0.60), (0.125, 0.668), (0.08, 0.70), (0.025, 0.703), (-0.022, 0.676), (-0.046, 0.625),
            (-0.05, 0.56)]
    arc2 = [(cx + r * math.cos(a * D2R), cz + r * math.sin(a * D2R)) for a in np.linspace(152, 270, 10)[:-1]]
    pts = [Vector((x, y, 0)) for x, y in [arc1[-1]] + lobe + [arc2[0]]]
    smooth_lobe = [(p.x, p.y) for p in rounded_path(pts, 0.03, 4)[1:-1]]
    outline = arc1 + smooth_lobe + arc2
    bm = bm_prism(outline, 0.095)
    F = frame((0, -0.30, 0), z=(0, -1, 0), x=(1, 0, 0))
    part('housing', bm, F, M['paint_y'], 'metal', bevel=0.012, segs=2, angle=50, bevel_angle=60)
    for a in (200, 320, 20, 120):
        x, zz = cx + 0.145 * math.cos(a * D2R), cz + 0.145 * math.sin(a * D2R)
        hexbolt(f'hsb{a}', (x, -0.395, zz), (0, -1, 0), M, 0.0055, 0.0045, washer=False)
    hexbolt('hsb_top', (0.03, -0.395, 0.67), (0, -1, 0), M, 0.0055, 0.0045, washer=False)

    # recoil starter: domed cover, rope guide, rope and T-handle
    RF = frame((cx, -0.395, cz), z=(0, -1, 0), x=(1, 0, 0))
    rprof = [(0, -0.002), (0.118, -0.002), (0.118, 0.006), (0.112, 0.012), (0.106, 0.028), (0.096, 0.040),
             (0.072, 0.049), (0.05, 0.052), (0.046, 0.058), (0.03, 0.06), (0.0, 0.061)]
    bm, _ = bm_lathe(rprof, 24)
    part('recoil', bm, RF, M['recoil'], 'metal', sharp=40)
    for a in (90, 210, 330):
        hexbolt(f'rcb{a}', RF @ Vector((0.111 * math.cos(a * D2R), 0.111 * math.sin(a * D2R), 0.006)),
                (0, -1, 0), M, 0.005, 0.004, washer=False)
    ga = 104 * D2R
    gpos = Vector((cx + 0.103 * math.cos(ga), -0.418, cz + 0.103 * math.sin(ga)))
    gdir = Vector((0.0, -0.18, 1.0)).normalized()
    bm, _ = bm_lathe([(0, 0), (0.011, 0), (0.011, 0.012), (0.008, 0.018), (0.0, 0.018)], 10)
    part('ropeguide', bm, frame(gpos - gdir * 0.006, z=gdir), M['plastic'], 'metal', sharp=40)
    hpos = gpos + gdir * 0.034
    part('rope', bm_tube([gpos + gdir * 0.010, hpos], 0.0032, 8), Matrix(), M['rope'], 'metal', sharp=60)
    gax = Vector((1, 0, 0))                              # grip axis, perpendicular to the rope
    hprof = [(0, -0.052), (0.008, -0.052), (0.0125, -0.047), (0.0135, -0.03), (0.0125, -0.012), (0.011, 0.0),
             (0.0125, 0.012), (0.0135, 0.03), (0.0125, 0.047), (0.008, 0.052), (0, 0.052)]
    bm, _ = bm_lathe(hprof, 10)
    part('thandle', bm, frame(hpos + gdir * 0.008, z=gax, x=gdir), M['plastic'], 'metal', sharp=45)
    PULL = hpos + gdir * 0.008

    # air cleaner with intake louvres; carburettor, intake elbow, choke lever
    acx, acz, acw, ach = 0.214, 0.638, 0.128, 0.15
    acy0, acy1 = -0.47, -0.335
    part('aircleaner', bm_box(acw, acy1 - acy0, ach), frame((acx, (acy0 + acy1) / 2, acz)), M['paint_y'], 'metal',
         bevel=0.014, segs=3)
    # recessed grille frame and louvres on the front face
    gw, gh = acw - 0.03, ach - 0.035
    part('grillerecess', bm_box(gw, 0.006, gh), frame((acx, acy0 + 0.002, acz)), M['bell'], 'metal',
         bevel=0.002, segs=1)
    nl = 7
    for k in range(nl):
        zz = acz - gh / 2 + gh * (k + 0.5) / nl
        part(f'louvre{k}', bm_box(gw - 0.006, 0.0018, gh / nl * 1.05), frame((acx, acy0 - 0.0015, zz), (35, 0, 0)),
             M['paint_y'], 'metal', angle=50)
    INTAKE = Vector((acx, acy0 - 0.004, acz))
    # wing-nut cover clips on the sides
    for s in (-1, 1):
        part(f'acclip{s}', bm_box(0.004, 0.03, 0.05), frame((acx + s * (acw / 2 + 0.002), -0.40, acz)), M['zinc'],
             'metal', bevel=0.001, segs=1)
    part('carb', bm_box(0.05, 0.055, 0.048), frame((0.19, -0.21, 0.635)), M['alu'], 'metal', bevel=0.008, segs=2)
    part('elbow', bm_tube(rounded_path([(0.195, -0.235, 0.635), (0.20, -0.29, 0.64), (0.205, -0.34, 0.64)], 0.02, 3),
                          0.017, 12), Matrix(), M['rubber'], 'metal', sharp=60)
    part('choke', bm_box(0.008, 0.022, 0.006), frame((0.218, -0.245, 0.622), (0, 0, -20)), M['plastic'], 'metal',
         bevel=0.0015, segs=1)
    return dict(PULL=PULL, INTAKE=INTAKE, CF=CF, ztop=ztop)


def build_alternator(M):
    AF = frame((AX, -0.02, AZ), z=(0, 1, 0), x=(1, 0, 0))
    # adapter (cast alu) with ventilation windows
    prof = [(0.12, -0.004), (0.136, 0.0), (0.136, 0.008), (0.141, 0.013), (0.150, 0.068), (0.153, 0.082), (0.10, 0.082)]
    bm, _ = bm_lathe(prof, 20)
    win = [f for f in bm.faces if 0.02 < f.calc_center_median().z < 0.06 and len(f.verts) == 4]
    win = [f for f in win if int(round((math.atan2(f.calc_center_median().y, f.calc_center_median().x) + math.pi)
                                       / (2 * math.pi) * 20)) % 2 == 0]
    bmesh.ops.inset_individual(bm, faces=win, thickness=0.0035, depth=-0.007)
    part('adapter', bm, AF, M['alu'], 'metal', sharp=40)
    # stator drum
    prof = [(0.12, 0.08), (0.156, 0.08), (0.158, 0.085), (0.158, 0.212), (0.161, 0.215), (0.161, 0.223),
            (0.158, 0.226), (0.158, 0.355), (0.156, 0.36), (0.12, 0.36)]
    bm, _ = bm_lathe(prof, 28)
    part('drum', bm, AF, M['paint'], 'metal', sharp=40)
    # end bell with vent slots and bearing boss
    prof = [(0.12, 0.358), (0.153, 0.358), (0.153, 0.374), (0.146, 0.388), (0.126, 0.428), (0.092, 0.444),
            (0.054, 0.448), (0.05, 0.454), (0.047, 0.468), (0.035, 0.472), (0.0, 0.473)]
    bm, _ = bm_lathe(prof, 24)
    slots = [f for f in bm.faces if 0.392 < f.calc_center_median().z < 0.425 and len(f.verts) == 4]
    slots = [f for f in slots if int(round((math.atan2(f.calc_center_median().y, f.calc_center_median().x) + math.pi)
                                           / (2 * math.pi) * 24)) % 2 == 0]
    bmesh.ops.inset_individual(bm, faces=slots, thickness=0.003, depth=-0.008)
    part('endbell', bm, AF, M['bell'], 'metal', sharp=40)
    for k in range(4):
        a = (45 + 90 * k) * D2R
        x, y = 0.1655 * math.cos(a), 0.1655 * math.sin(a)
        part(f'tbolt{k}', bm_cyl(0.0042, 0.30, 8, center=False), AF @ frame((x, y, 0.075)), M['steel'], 'metal',
             sharp=50)
        hexbolt(f'tbn{k}', AF @ Vector((x, y, 0.375)), (0, 1, 0), M, 0.0058, 0.005, washer=False)
    # saddle foot onto the rear mounts
    part('altfoot', bm_box(0.21, 0.07, 0.008), frame((AX, 0.30, MOUNT_TOP + 0.004)), M['paint'], 'metal',
         bevel=0.002, segs=1)
    part('altweb', bm_box(0.13, 0.055, 0.03), frame((AX, 0.30, MOUNT_TOP + 0.022)), M['paint'], 'metal',
         bevel=0.003, segs=1)
    for x in (AX - 0.08, AX + 0.08):
        hexbolt(f'altfb{x}', (x, 0.30, MOUNT_TOP + 0.008), (0, 0, 1), M, 0.0065, 0.005)
    # terminal box on top of the drum, conduit to the panel
    part('tbox', bm_box(0.09, 0.11, 0.055), frame((AX, 0.20, 0.583)), M['paint'], 'metal', bevel=0.008, segs=2)
    part('tboxlid', bm_box(0.094, 0.114, 0.006), frame((AX, 0.20, 0.612)), M['paint'], 'metal', bevel=0.003, segs=2)
    for dx in (-0.038, 0.038):
        for dy in (-0.048, 0.048):
            dome(f'tbs{dx}{dy}', (AX + dx, 0.20 + dy, 0.615), (0, 0, 1), M, 0.0035, 0.002, 'steel', 6)
    cpath = [(AX - 0.04, 0.20, 0.585), (-0.02, 0.20, 0.585), (-0.10, 0.20, 0.52), (-0.112, 0.10, 0.462),
             (-0.112, -0.25, 0.452), (-0.112, -0.34, 0.47)]
    part('conduit', bm_tube(rounded_path(cpath, 0.045, 3), 0.0085, 8), Matrix(), M['cable'], 'metal', sharp=60)
    part('gland2', bm_cyl(0.012, 0.014, 6, center=False), frame((AX - 0.045, 0.20, 0.585), z=(-1, 0, 0)),
         M['zinc'], 'metal', sharp=40)


def build_exhaust(M):
    MF = frame((-0.17, -0.275, 0.60), z=(0, 1, 0), x=(1, 0, 0))
    prof = [(0.0, -0.004), (0.7, -0.004), (0.93, 0.004), (1.0, 0.016), (1.0, 0.259), (0.93, 0.271), (0.7, 0.279),
            (0.0, 0.279)]
    bm, _ = bm_lathe(prof, 20, sx=0.052, sy=0.062)
    part('muffler', bm, MF, M['muffler'], 'metal', sharp=40)
    part('mseam1', bm_lathe([(1.03, 0.012), (1.03, 0.02)], 20, sx=0.052, sy=0.062)[0], MF, M['muffler'], 'metal',
         smooth=True, sharp=60)
    # heat shield: perforated sheet over the top and outer side
    SF = frame((-0.17, -0.275, 0.60), z=(0, 1, 0), x=(-0.55, 0, 0.835))
    sp = [(1.0, 0.025), (1.0, 0.245), (0.975, 0.245), (0.975, 0.025), (1.0, 0.025)]
    bm, _ = bm_lathe(sp, 22, sx=0.068, sy=0.072, a0=-75 * D2R, a1=75 * D2R)
    part('shield', bm, SF, M['shield'], 'metal', sharp=45)
    for z in (0.06, 0.21):
        for a in (-50, 50):
            v = SF @ Vector((0.06 * math.cos(a * D2R), 0.064 * math.sin(a * D2R), z))
            w = SF @ Vector((0.0, 0.0, z))
            dvec = (v - w).normalized()
            part(f'stand{z}{a}', bm_cyl(0.004, 0.014, 6, center=False), frame(v - dvec * 0.004, z=dvec), M['steel'],
                 'metal', sharp=50)
            hexbolt(f'shb{z}{a}', v + dvec * 0.0115, dvec, M, 0.0045, 0.0035, washer=False)
    # header pipe from the exhaust port, with a flange
    port = Vector((-0.032, -0.17, 0.60))
    part('xflange', bm_box(0.008, 0.05, 0.03), frame(port + Vector((0.002, 0, 0))), M['steel'], 'metal',
         bevel=0.002, segs=1)
    part('header', bm_tube([port, port + Vector((-0.03, 0, 0)), Vector((-0.118, -0.17, 0.60))], 0.012, 12),
         Matrix(), M['muffler'], 'metal', sharp=60)
    # tailpipe out of the rear end, angled down and out, with an open tip
    tp = rounded_path([(-0.17, -0.01, 0.585), (-0.17, 0.05, 0.582), (-0.205, 0.10, 0.555)], 0.03, 5)
    part('tailpipe', bm_tube(tp, 0.011, 12, caps=False), Matrix(), M['muffler'], 'metal', sharp=60)
    tdir = (Vector(tp[-1]) - Vector(tp[-2])).normalized()
    bm, _ = bm_lathe([(0.0115, -0.012), (0.0115, 0.004), (0.0088, 0.004), (0.0088, -0.01), (0.0, -0.01)], 12)
    part('tailtip', bm, frame(Vector(tp[-1]), z=tdir), M['muffler'], 'metal', sharp=50)
    # bracket strap to the crankcase
    part('mbracket', bm_tube([(-0.13, -0.10, 0.56), (-0.07, -0.10, 0.49), (-0.045, -0.10, 0.48)], 0,
                             flat=(0.025, 0.004)), Matrix(), M['steel'], 'metal', sharp=50)


def build_tank(M):
    tx0, tx1, ty0, ty1 = -0.25, 0.25, -0.33, 0.33
    tz0, tz1 = ZT + TR + 0.010, ZT + TR + 0.010 + 0.18
    tc = ((tx0 + tx1) / 2, (ty0 + ty1) / 2, (tz0 + tz1) / 2)
    part('tank', bm_box(tx1 - tx0, ty1 - ty0, tz1 - tz0), frame(tc), M['paint'], 'metal', bevel=0.032, segs=3,
         angle=50)
    # welded seam lip at mid height: rounded rectangle slab
    hw, hl, rr = (tx1 - tx0) / 2 + 0.006, (ty1 - ty0) / 2 + 0.006, 0.034
    ol = []
    for cx_, cy_, a0 in ((hw - rr, hl - rr, 0), (-hw + rr, hl - rr, 90), (-hw + rr, -hl + rr, 180),
                         (hw - rr, -hl + rr, 270)):
        for a in np.linspace(a0, a0 + 90, 5):
            ol.append((cx_ + rr * math.cos(a * D2R), cy_ + rr * math.sin(a * D2R)))
    part('tanklip', bm_prism(ol, 0.004), frame((0, 0, tc[2] - 0.002)), M['paint'], 'metal', bevel=0.0012, segs=1,
         angle=50)
    # filler neck and cap
    fx, fy = 0.12, -0.19
    part('fillneck', bm_cyl(0.028, 0.016, 16, center=False), frame((fx, fy, tz1 - 0.004)), M['zinc'], 'metal',
         sharp=40)
    cprof = [(0, 0), (0.037, 0), (0.038, 0.004), (0.038, 0.017), (0.035, 0.022), (0.014, 0.023), (0.012, 0.028),
             (0.0, 0.029)]
    bm, _ = bm_lathe(cprof, 16)
    # knurl: push alternate columns in
    for v in bm.verts:
        rr_ = math.hypot(v.co.x, v.co.y)
        if rr_ > 0.0375 and 0.005 < v.co.z < 0.016:
            a = math.atan2(v.co.y, v.co.x)
            k = int(round((a + math.pi) / (2 * math.pi) * 16))
            if k % 2:
                v.co.x *= 0.93; v.co.y *= 0.93
    part('fillcap', bm, frame((fx, fy, tz1 + 0.011)), M['plastic'], 'metal', sharp=40)
    # float gauge: bezel, dial, needle pointing at empty
    gx, gy = -0.10, -0.20
    bm, _ = bm_lathe([(0.0, 0.0), (0.03, 0.0), (0.03, 0.004), (0.027, 0.007), (0.023, 0.0072), (0.022, 0.004),
                      (0.0, 0.004)], 12)
    part('gaugebezel', bm, frame((gx, gy, tz1 - 0.001)), M['zinc'], 'metal', sharp=40)
    part('gaugedial', bm_cyl(0.0222, 0.002, 16, center=False), frame((gx, gy, tz1 + 0.0028)), M['gauge'], 'metal',
         sharp=40)
    a = 140 * D2R
    part('needle', bm_box(0.017, 0.0022, 0.0012), frame((gx + 0.0075 * math.cos(a), gy + 0.0075 * math.sin(a),
                                                         tz1 + 0.0052), (0, 0, 140)), M['plastic'], 'metal',
         bevel=0.0003, segs=1)
    part('needlehub', bm_cyl(0.0028, 0.002, 8, center=False), frame((gx, gy, tz1 + 0.0045)), M['plastic'], 'metal')
    # hold-down straps over the supports
    for ty in (-0.25, 0.25):
        bx = 0.262
        pts = [(-bx, ty, ZT + TR + 0.002), (-bx, ty, tz1 + 0.0035), (bx, ty, tz1 + 0.0035), (bx, ty, ZT + TR + 0.002)]
        path = rounded_path(pts, 0.04, 6)
        part(f'strap{ty}', bm_tube(path, 0, flat=(0.03, 0.0028)), Matrix(), M['zinc'], 'metal', sharp=50)
        for s in (-1, 1):
            hexbolt(f'strapb{ty}{s}', (s * (bx + 0.0014), ty, ZT + TR + 0.018), (s, 0, 0), M, 0.0055, 0.0045, washer=False)
    # fuel outlet, shut-off valve and hose to the carburettor
    vpos = Vector((0.175, -0.24, tz0))
    part('fuelfit', bm_cyl(0.008, 0.016, 6, center=False), frame(vpos, z=(0, 0, -1)), M['brass'], 'metal', sharp=40)
    part('fuelvalve', bm_box(0.018, 0.016, 0.022), frame(vpos + Vector((0, 0, -0.026))), M['brass'], 'metal',
         bevel=0.002, segs=1)
    part('valvelever', bm_box(0.03, 0.006, 0.004), frame(vpos + Vector((0.014, -0.006, -0.024)), (0, 0, 15)),
         M['plastic'], 'metal', bevel=0.001, segs=1)
    hose = rounded_path([vpos + Vector((0, 0, -0.036)), vpos + Vector((0.004, -0.01, -0.08)), (0.205, -0.235, 0.70),
                         (0.195, -0.215, 0.662)], 0.025, 4)
    part('fuelhose', bm_tube(hose, 0.0045, 8), Matrix(), M['rubber'], 'metal', sharp=60)
    return tz1


def build_panel(M):
    x0, x1, z0, z1, y0, y1 = -0.285, -0.075, 0.40, 0.70, -0.45, -0.33
    cx, cz = (x0 + x1) / 2, (z0 + z1) / 2
    part('panelbox', bm_box(x1 - x0, y1 - y0, z1 - z0), frame((cx, (y0 + y1) / 2, cz)), M['paint'], 'metal',
         bevel=0.011, segs=3)
    fy = y0 - 0.002
    part('faceplate', bm_box(x1 - x0 - 0.018, 0.004, z1 - z0 - 0.018), frame((cx, fy, cz)), M['panel'], 'metal',
         bevel=0.0015, segs=1)
    F = fy - 0.002                                       # front surface of the faceplate
    for dx in (-1, 1):
        for dz in (-1, 1):
            dome(f'fps{dx}{dz}', (cx + dx * 0.088, F, cz + dz * 0.13), (0, -1, 0), M, 0.0042, 0.0022, 'zinc', 6)
    out = (0, -1, 0)
    # hour meter
    part('hmbezel', bm_box(0.046, 0.010, 0.03), frame((-0.237, F - 0.005, 0.655)), M['plastic'], 'metal',
         bevel=0.003, segs=2)
    part('hmglass', bm_box(0.032, 0.002, 0.013), frame((-0.237, F - 0.0101, 0.655)), M['glass'], 'metal',
         bevel=0.0006, segs=1)
    # run lamp bezel (the lens is its own object, see build_generator)
    bm, _ = bm_lathe([(0.0, 0.0), (0.012, 0.0), (0.012, 0.004), (0.0105, 0.006), (0.0082, 0.0062), (0.0078, 0.003),
                      (0.0, 0.003)], 12)
    part('lampbezel', bm, frame((-0.18, F, 0.655), z=out), M['zinc'], 'metal', sharp=40)
    LAMP = Vector((-0.18, F - 0.003, 0.655))
    # run/stop rocker switch
    part('swbezel', bm_box(0.026, 0.007, 0.036), frame((-0.123, F - 0.0035, 0.655)), M['plastic'], 'metal',
         bevel=0.002, segs=2)
    part('rocker', bm_box(0.017, 0.008, 0.027), frame((-0.123, F - 0.008, 0.655), (12, 0, 0)), M['plastic'],
         'metal', bevel=0.0025, segs=2)
    # blank, worn label strips
    part('label1', bm_box(0.17, 0.0012, 0.013), frame((cx, F - 0.0006, 0.616)), M['label'], 'metal')
    part('label2', bm_box(0.05, 0.0012, 0.01), frame((-0.13, F - 0.0006, 0.53)), M['label'], 'metal')
    # main breaker (2-pole) and a push-reset breaker
    part('brk', bm_box(0.042, 0.016, 0.048), frame((-0.228, F - 0.008, 0.565)), M['plastic'], 'metal',
         bevel=0.002, segs=2)
    part('brkslot', bm_box(0.022, 0.003, 0.02), frame((-0.228, F - 0.0165, 0.565)), M['glass'], 'metal')
    part('brklever', bm_box(0.018, 0.016, 0.007), frame((-0.228, F - 0.022, 0.571), (-25, 0, 0)), M['plastic'],
         'metal', bevel=0.0015, segs=1)
    hexbolt('pbnut', (-0.13, F, 0.567), out, M, 0.011, 0.005, 'zinc', washer=False)
    bm, _ = bm_lathe([(0, 0), (0.0065, 0), (0.0065, 0.008), (0.005, 0.0105), (0, 0.011)], 12)
    part('pbbutton', bm, frame((-0.13, F - 0.004, 0.567), z=out), M['plastic'], 'metal', sharp=40)
    # twist-lock receptacles (one under a closed rubber flap)
    for nm, x, R, mat in (('rcp1', -0.235, 0.021, 'outlet'), ('rcp2', -0.168, 0.017, 'outlet_s')):
        bm, _ = bm_lathe([(R, 0), (R + 0.008, 0), (R + 0.008, 0.003), (R + 0.004, 0.006), (R, 0.0065),
                          (R, 0.0)], 16)
        part(nm + 'ring', bm, frame((x, F, 0.472), z=out), M['plastic'], 'metal', sharp=40)
        part(nm, bm_cyl(R, 0.004, 16, center=False), frame((x, F, 0.472), z=out), M[mat], 'metal', sharp=40)
    bm, _ = bm_lathe([(0, 0), (0.025, 0), (0.025, 0.006), (0.021, 0.011), (0.0, 0.012)], 16)
    part('rcp2flap', bm, frame((-0.168, F - 0.0062, 0.472), z=out), M['rubber'], 'metal', sharp=40)
    part('rcp2hinge', bm_box(0.016, 0.009, 0.006), frame((-0.168, F - 0.0045, 0.498)), M['rubber'], 'metal',
         bevel=0.002, segs=1)
    # ground lug on the left side: brass stud with a wing nut
    gpos = Vector((x0 - 0.0005, -0.425, 0.425))
    hexbolt('gl_base', gpos, (-1, 0, 0), M, 0.008, 0.004, 'brass', washer=False)
    part('gl_stud', bm_cyl(0.0032, 0.022, 8, center=False), frame(gpos, z=(-1, 0, 0)), M['steel'], 'metal', sharp=50)
    part('gl_hub', bm_cyl(0.0065, 0.008, 8, center=False), frame(gpos + Vector((-0.009, 0, 0)), z=(-1, 0, 0)),
         M['brass'], 'metal', sharp=40)
    for s in (-1, 1):
        part(f'gl_wing{s}', bm_box(0.006, 0.0025, 0.014), frame(gpos + Vector((-0.013, 0, s * 0.011)), (0, 0, 0)),
             M['brass'], 'metal', bevel=0.001, segs=1)
    # cable gland, ribbed strain relief and a short stub of the power cable
    gl = Vector((-0.104, F, 0.447))
    hexbolt('gland', gl, out, M, 0.0135, 0.010, 'plastic', washer=False)
    prof = [(0, 0.0), (0.011, 0.0)]
    for k in range(4):
        z = 0.008 + k * 0.011
        rr = 0.0108 - k * 0.0006
        prof += [(rr, z), (rr - 0.0012, z + 0.004)]
    prof += [(0.0072, 0.056), (0.0, 0.056)]
    bm, _ = bm_lathe(prof, 10)
    part('strain', bm, frame(gl + Vector((0, -0.010, 0)), z=out), M['rubber'], 'metal', sharp=45)
    cs = rounded_path([gl + Vector((0, -0.06, 0)), gl + Vector((0, -0.095, -0.004)),
                       gl + Vector((0, -0.14, -0.04))], 0.04, 5)
    part('cablestub', bm_tube(cs, 0.0066, 10), Matrix(), M['cable'], 'metal', sharp=60)
    PORT = Vector(cs[-1])
    PDIR = (Vector(cs[-1]) - Vector(cs[-2])).normalized()
    return dict(LAMP=LAMP, PORT=PORT, PDIR=PDIR, F=F)


def build_roof(M):
    """Corrugated sheet 1.9 m (X) x 2.0 m (Y) with corrugations along Y, on two timber purlins.
    Origin at the sheet centre; built flat."""
    W, Lr, pitch, A = 1.90, 2.00, 0.076, 0.009
    nx = int(round(W / pitch)) * 6
    ys = [-1.0, -0.85, -0.7, -0.35, 0.0, 0.35, 0.7, 0.85, 1.0]
    bm = bmesh.new()
    rng = random.Random(7)
    V = []
    ny = len(ys) - 1
    for j in range(ny + 1):
        y = ys[j] * Lr / 2
        row = []
        for i in range(nx + 1):
            x = -W / 2 + W * i / nx
            z = A * math.sin(2 * math.pi * (x + W / 2) / pitch)
            # gentle sag between purlins, a dented corner and a slight lift of the free edges
            z += -0.006 * math.cos(math.pi * y / 1.4) ** 2 * (abs(y) < 0.7)
            z += 0.012 * max(0.0, (abs(y) - 0.75) / 0.25) ** 2
            z += -0.01 * math.exp(-((x - 0.7) ** 2 + (y + 0.85) ** 2) / 0.02)
            row.append(bm.verts.new((x, y, z)))
        V.append(row)
    for j in range(ny):
        for i in range(nx):
            bm.faces.new((V[j][i], V[j][i + 1], V[j + 1][i + 1], V[j + 1][i]))
    ob = mesh_obj('roofsheet', bm, M['galv'])
    md = ob.modifiers.new('sol', 'SOLIDIFY')
    md.thickness = 0.0009
    md.offset = -1
    apply_mods(ob)
    ob.data.polygons.foreach_set('use_smooth', [True] * len(ob.data.polygons))
    ob.data.set_sharp_from_angle(angle=60 * D2R)
    set_part_attrs(ob, Matrix())
    PARTS.setdefault('roof', []).append(ob)
    for s in (-1, 1):
        part(f'purlin{s}', bm_box(1.96, 0.065, 0.09), frame((0, s * 0.70, -A - 0.045 - 0.0009)), M['wood'], 'roof',
             bevel=0.005, segs=2)
        k = 0
        x = -W / 2 + pitch / 4
        while x < W / 2:
            if k % 2 == 0:
                z = A - 0.006 * math.cos(math.pi * (s * 0.7) / 1.4) ** 2
                part(f'rw{s}{k}', bm_cyl(0.0085, 0.003, 8, center=False), frame((x, s * 0.70, z)), M['rubber'],
                     'roof', sharp=40)
                hexbolt(f'rs{s}{k}', (x, s * 0.70, z + 0.003), (0, 0, 1), M, 0.0055, 0.006, 'zinc', group='roof')
            x += pitch
            k += 1


def build_generator():
    sc = reset()
    random.seed(11)
    M = gen_materials()
    build_skid(M)
    build_frame(M)
    build_mounts(M)
    E = build_engine(M)
    build_alternator(M)
    build_exhaust(M)
    tz1 = build_tank(M)
    Pn = build_panel(M)
    # run lamp lens: its own object and material
    lm = new_mat('run_lamp')
    b = next(n for n in lm.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
    b.inputs['Base Color'].default_value = (0.03, 0.16, 0.05, 1)
    b.inputs['Roughness'].default_value = 0.18
    b.inputs['Emission Color'].default_value = (0.0, 0.0, 0.0, 1)
    b.inputs['Emission Strength'].default_value = 0.0
    prof = [(0, 0), (0.0076, 0), (0.0076, 0.002)] + [(0.0076 * math.cos(t), 0.002 + 0.0055 * math.sin(t))
                                                    for t in np.linspace(0.3, 1.5, 4)] + [(0, 0.0075)]
    bm, _ = bm_lathe(prof, 12)
    lamp = part('run_lamp', bm, frame(Pn['LAMP'], z=(0, -1, 0)), lm, 'lamp', sharp=60)
    # roof
    M['galv'] = sh_galv('g_galv')
    build_roof(M)
    return dict(M=M, E=E, Pn=Pn, lamp=lamp)


def finish_generator(info):
    E, Pn, lamp = info['E'], info['Pn'], info['lamp']
    if '--tris' in sys.argv:
        import collections
        agg = collections.Counter()
        for o in PARTS['metal']:
            agg[re.sub(r'[-0-9.]+.*$', '', o.name)] += tri_count(o)
        print('TRIS', agg.most_common(40))
    metal = join(PARTS['metal'], 'gen_metal')
    wood = join(PARTS['wood'], 'gen_wood')
    roof = join(PARTS['roof'], 'shelter_roof')
    print('triangles: metal', tri_count(metal), 'wood', tri_count(wood), 'lamp', tri_count(lamp),
          'roof', tri_count(roof))
    roof.location = (0, 0, 12)          # out of the way of the generator's bakes (and vice versa)
    if not QUICK:
        cycles_setup()
        bake_group(metal, 'generator_metal', 1024, ss=2, samples=24, ao_mix=0.45, orm_ds=2)
        bake_group(wood, 'generator_wood', 1024, ss=1, samples=32, metal=False, ao_mix=0.5)
        bake_group(roof, 'shelter_roof', 1024, ss=1, samples=32, ao_mix=0.4, normal_size=512, orm_ds=2)
    body = join([metal, wood], 'generator_body')
    root = empty('generator', (0, 0, 0), size=0.3)
    body.parent = root
    lamp.parent = root
    e1 = empty('intake', E['INTAKE'], root)
    e2 = empty('cable_port', Pn['PORT'], root)
    e3 = empty('pull_handle', E['PULL'], root)
    roof.location = (0, 0, 1.95)
    objs = [root, body, lamp, e1, e2, e3, roof]
    print('generator body triangles (incl. lamp):', tri_count(body) + tri_count(lamp))
    return objs


# --------------------------------------------------------------------------
# previews and verification (from the compressed GLB in a fresh scene)
# --------------------------------------------------------------------------
def look_at(cam, loc, target, lens=50):
    cam.location = loc
    d = Vector(target) - Vector(loc)
    cam.rotation_euler = d.to_track_quat('-Z', 'Y').to_euler()
    cam.data.lens = lens


def preview_rig(kind):
    sc = bpy.context.scene
    sc.render.engine = 'BLENDER_EEVEE'
    ee = sc.eevee
    for k, v in (('taa_render_samples', 64), ('use_raytracing', True), ('use_shadows', True),
                 ('shadow_ray_count', 2), ('shadow_step_count', 8)):
        try:
            setattr(ee, k, v)
        except Exception:
            pass
    try:
        ee.ray_tracing_options.resolution_scale = '1'
    except Exception:
        pass
    sc.render.resolution_x, sc.render.resolution_y = 1200, 800
    sc.render.image_settings.file_format = 'PNG'
    sc.render.film_transparent = False
    sc.view_settings.view_transform = 'AgX'
    sc.view_settings.look = 'None'
    w = bpy.data.worlds.new('pworld')
    sc.world = w
    w.use_nodes = True
    bg = next(n for n in w.node_tree.nodes if n.type == 'BACKGROUND')
    cam = link(bpy.data.objects.new('pcam', bpy.data.cameras.new('pcam')))
    sc.camera = cam

    def plane(name, size, loc, rot, col, rough=0.9):
        bm = bmesh.new()
        bmesh.ops.create_grid(bm, x_segments=1, y_segments=1, size=size / 2)
        ob = mesh_obj(name, bm)
        ob.location, ob.rotation_euler = loc, [r * D2R for r in rot]
        m = new_mat(name + '_m')
        b = next(n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
        b.inputs['Base Color'].default_value = (*col, 1)
        b.inputs['Roughness'].default_value = rough
        ob.data.materials.append(m)
        return ob
    lights = {}
    if kind == 'outdoor':
        bg.inputs[0].default_value = (0.62, 0.68, 0.78, 1)
        bg.inputs[1].default_value = 1.6
        sun = link(bpy.data.objects.new('psun', bpy.data.lights.new('psun', 'SUN')))
        sun.data.energy = 1.6
        sun.data.angle = 25 * D2R
        sun.data.color = (0.95, 0.96, 1.0)
        sun.rotation_euler = (55 * D2R, 0, 140 * D2R)
        plane('pground', 60, (0, 0, -0.001), (0, 0, 0), (0.72, 0.75, 0.80), 0.85)
        sc.view_settings.exposure = -0.3
    else:
        # dim log-cabin interior: warm stove glow and a cold little window
        bg.inputs[0].default_value = (0.05, 0.055, 0.06, 1)
        bg.inputs[1].default_value = 0.3
        plane('pfloor', 12, (0, 0, -0.001), (0, 0, 0), (0.09, 0.06, 0.04), 0.8)
        plane('pwall1', 12, (0, 1.12, 2), (90, 0, 0), (0.10, 0.062, 0.035), 0.85)
        plane('pwall2', 12, (-0.62, 0, 2), (0, 90, 0), (0.10, 0.062, 0.035), 0.85)
        stove = link(bpy.data.objects.new('pstove', bpy.data.lights.new('pstove', 'POINT')))
        stove.data.energy = 140
        stove.data.color = (1.0, 0.55, 0.25)
        stove.data.shadow_soft_size = 0.25
        stove.location = (1.6, -0.4, 0.55)
        win = link(bpy.data.objects.new('pwin', bpy.data.lights.new('pwin', 'AREA')))
        win.data.energy = 60
        win.data.size = 0.6
        win.data.color = (0.75, 0.85, 1.0)
        win.location = (0.2, -1.6, 1.6)
        win.rotation_euler = (-60 * D2R, 0, 10 * D2R)
        lights = dict(stove=stove, win=win)
        sc.view_settings.exposure = 0.6
    return cam, lights


def render_shots(cam, shots, prefix):
    sc = bpy.context.scene
    os.makedirs(PREVIEW, exist_ok=True)
    paths = []
    for name, loc, tgt, lens in shots:
        look_at(cam, loc, tgt, lens)
        sc.render.filepath = PREVIEW + f'{prefix}_{name}.png'
        bpy.ops.render.render(write_still=True)
        paths.append(sc.render.filepath)
        print('rendered', sc.render.filepath)
    return paths


GEN_SHOTS = [
    ('front34', (1.55, -2.35, 1.45), (0.0, 0.0, 0.48), 45),
    ('rear34', (-1.7, 2.1, 1.35), (0.0, 0.0, 0.48), 45),
    ('side', (2.5, -0.35, 0.75), (0.0, 0.0, 0.48), 45),
    ('panel_close', (-0.42, -1.05, 0.78), (-0.13, -0.44, 0.56), 50),
    ('engine_close', (0.75, -1.05, 0.95), (0.12, -0.35, 0.55), 45),
    ('roof', (3.0, -3.9, 2.3), (0.0, 0.0, 1.0), 40),
]
BUNK_SHOTS = [
    ('day34', (1.7, -2.0, 1.55), (0.0, 0.05, 0.42), 40),
    ('side', (2.6, 0.0, 0.9), (0.0, 0.0, 0.42), 40),
    ('close_head', (0.75, 0.15, 0.95), (0.0, 0.62, 0.5), 45),
    ('close_foot', (0.8, -1.55, 0.85), (0.0, -0.7, 0.45), 45),
    ('head_end', (0.35, 2.4, 1.2), (0.0, 0.0, 0.45), 40),
]


def to_gltf(v):
    return (round(v[0], 4), round(v[2], 4), round(-v[1], 4))


def verify_scene(name):
    """Print the node contract, bounds (glTF axes) and triangle counts of the imported model."""
    print('=== verify', name)
    sc = bpy.context.scene
    dg = bpy.context.evaluated_depsgraph_get()
    tot = 0
    bb_all = {}
    for o in sc.objects:
        if o.name.startswith('p') and o.name[1:] in ('cam', 'sun', 'ground', 'floor', 'wall1', 'wall2', 'stove', 'win'):
            continue
        root = o
        while root.parent is not None:
            root = root.parent
        if o.type == 'MESH':
            ev = o.evaluated_get(dg)
            me = ev.to_mesh()
            me.calc_loop_triangles()
            n = len(me.loop_triangles)
            pts = [o.matrix_world @ v.co for v in me.vertices]
            ev.to_mesh_clear()
            lo = Vector((min(p.x for p in pts), min(p.y for p in pts), min(p.z for p in pts)))
            hi = Vector((max(p.x for p in pts), max(p.y for p in pts), max(p.z for p in pts)))
            g0, g1 = to_gltf(lo), to_gltf(hi)
            print(f'  mesh {o.name:24s} parent={o.parent.name if o.parent else None} tris={n} mats='
                  f'{[m.name for m in o.data.materials]} bounds x[{g0[0]},{g1[0]}] y[{g0[1]},{g1[1]}] '
                  f'z[{min(g0[2], g1[2])},{max(g0[2], g1[2])}]')
            bb = bb_all.setdefault(root.name, [lo.copy(), hi.copy(), 0])
            bb[0] = Vector(map(min, bb[0], lo)); bb[1] = Vector(map(max, bb[1], hi)); bb[2] += n
        else:
            print(f'  node {o.name:24s} type={o.type} parent={o.parent.name if o.parent else None} '
                  f'pos(glTF)={to_gltf(o.matrix_world.translation)}')
    for r, (lo, hi, n) in bb_all.items():
        g0, g1 = to_gltf(lo), to_gltf(hi)
        print(f'  ROOT {r}: tris={n} x[{g0[0]},{g1[0]}] y[{g0[1]},{g1[1]}] z[{min(g0[2], g1[2])},{max(g0[2], g1[2])}]')


def import_glb(path):
    try:
        bpy.ops.import_scene.gltf(filepath=path)
        return True
    except Exception as ex:
        print('import failed', path, ex)
        return False


def preview_glb(name):
    reset()
    path = OUT + f'{name}.glb'
    if not import_glb(path):
        reset()
        path = EXPORT + f'{name}_raw.glb'
        import_glb(path)
    print('previewing', path, os.path.getsize(path))
    verify_scene(name)
    if name == 'generator':
        cam, _ = preview_rig('outdoor')
        render_shots(cam, GEN_SHOTS, 'generator')
    else:
        cam, L = preview_rig('interior')
        render_shots(cam, BUNK_SHOTS[2:4], 'bunk_warm')
        L['stove'].data.energy = 0
        L['win'].data.energy = 0
        w = bpy.context.scene.world
        bg = next(n for n in w.node_tree.nodes if n.type == 'BACKGROUND')
        bg.inputs[0].default_value = (0.62, 0.68, 0.78, 1)
        bg.inputs[1].default_value = 1.2
        for o in list(bpy.context.scene.objects):
            if o.name in ('pwall1', 'pwall2'):
                bpy.data.objects.remove(o)
        sun = link(bpy.data.objects.new('psun', bpy.data.lights.new('psun', 'SUN')))
        sun.data.energy = 1.5
        sun.data.angle = 25 * D2R
        sun.rotation_euler = (55 * D2R, 0, 140 * D2R)
        bpy.context.scene.view_settings.exposure = -0.2
        render_shots(cam, BUNK_SHOTS, 'bunk_day')
        # warm interior 3/4
        sun.data.energy = 0
        bg.inputs[0].default_value = (0.05, 0.055, 0.06, 1)
        bg.inputs[1].default_value = 0.3
        L['stove'].data.energy = 140
        L['win'].data.energy = 60
        bpy.context.scene.view_settings.exposure = 0.6
        render_shots(cam, BUNK_SHOTS[:1], 'bunk_warm')


def build_and_export(name):
    t0 = time.time()
    if name == 'generator':
        info = build_generator()
        objs = finish_generator(info)
    else:
        info = build_bunk()
        objs = finish_bunk(info)
    if QUICK:
        cam, _ = preview_rig('outdoor' if name == 'generator' else 'interior')
        render_shots(cam, GEN_SHOTS[:5] if name == 'generator' else BUNK_SHOTS, 'quick_' + name)
        return
    raw = EXPORT + f'{name}_raw.glb'
    print('raw GLB bytes', export_glb(objs, raw))
    print('packed GLB bytes', gltfpack(raw, OUT + f'{name}.glb'))
    bpy.ops.wm.save_as_mainfile(filepath=BASE + f'{name}.blend', compress=True)
    print(f'{name} done in {time.time() - t0:.0f}s')



# ==========================================================================
# MODEL 2: cabin bunk
# ==========================================================================
def stripes(g, s, period, bands):
    """Sum of soft stripe bands across coordinate s: bands = [(start, width), ...] in metres inside one period."""
    f = g.mul(g.frac(g.div(s, period)), period)
    m = None
    for a, w in bands:
        b = g.mul(g.smooth(a - 0.0006, a + 0.0006, f), g.smooth(a + w + 0.0006, a + w - 0.0006, f))
        m = b if m is None else g.add(m, b)
    return g.clamp01(m)


def sh_ticking(name, ground=(0.50, 0.45, 0.33), stripe=(0.075, 0.09, 0.125), period=0.034,
               bands=((0.0, 0.009), (0.016, 0.0025), (0.0215, 0.0025)), stains=1.0):
    """Striped mattress ticking: stripes run along the mattress (vertical on the borders), yellowed, with
    water and rust stains, grime along the seams and a body-shaped discolouration on top."""
    g = G(new_mat(name))
    lc = g.attr_vec('lc')
    x, y, z = g.sep(lc)
    nx, ny, nz = g.sep(g.geo('Normal'))
    ao = g.ao(0.05)
    side = g.smooth(0.55, 0.75, g.absf(nx))
    s = g.lerp(side, x, y)
    st = stripes(g, s, period, bands)
    weave = g.noise(g.vscale(lc, (900, 900, 900)), 1, 2, 0.5)
    col = g.mix(st, ground, stripe)
    col = g.mix(g.mul(g.noise(lc, 6, 4, 0.6), 0.5), col, scale_col(ground, 0.8))
    col = g.mix(g.mul(weave, 0.15), col, scale_col(ground, 1.2))
    # stains: soft blotch with a darker tide line
    sn = g.noise(lc, 4.5, 6, 0.65)
    blot = g.mul(g.smooth(0.56, 0.62, sn), 0.45 * stains)
    tide = g.mul(g.mul(g.smooth(0.555, 0.565, sn), g.smooth(0.58, 0.57, sn)), 0.6 * stains)
    col = g.mix(blot, col, (0.26, 0.18, 0.08), 'MULTIPLY')
    col = g.mix(tide, col, (0.16, 0.10, 0.045))
    body = g.mul(g.mul(g.smooth(0.3, 0.8, nz), g.smooth(0.55, 0.0, g.absf(g.sub(y, 0.1)))), 0.35 * stains)
    col = g.mix(body, col, (0.38, 0.30, 0.16), 'MULTIPLY')
    rust = g.mul(g.smooth(0.70, 0.74, g.noise(lc, 14, 4, 0.6)), 0.6 * stains)
    col = g.mix(rust, col, (0.16, 0.06, 0.02))
    col = g.mix(g.clamp01(g.mul(g.one_minus(ao), 1.4)), col, (0.04, 0.032, 0.022))
    rough = g.add(0.88, g.mul(weave, 0.1))
    height = g.add(g.mul(weave, 0.6), g.mul(st, 0.15))
    return g.finish(col, rough, 0.0, height, 0.0016, ao)


def sh_cotton(name, base=(0.46, 0.44, 0.38)):
    """Old cotton pillowcase: off-white, yellowed where the head lies, hem stitching at the open end."""
    g = G(new_mat(name))
    lc = g.attr_vec('lc')
    x, y, z = g.sep(lc)
    ao = g.ao(0.04)
    weave = g.noise(g.vscale(lc, (1100, 1100, 1100)), 1, 2, 0.5)
    col = g.mix(g.noise(lc, 5, 4, 0.6), scale_col(base, 0.88), scale_col(base, 1.06))
    col = g.mix(g.mul(weave, 0.2), col, scale_col(base, 1.15))
    head = g.mul(g.smooth(0.22, 0.02, g.math('SQRT', g.add(g.mul(x, x), g.mul(y, y)))), 0.5)
    col = g.mix(head, col, (0.40, 0.33, 0.20), 'MULTIPLY')
    hem = g.add(stripes(g, g.sub(x, 0.255), 1.0, ((0.0, 0.0015),)), stripes(g, g.sub(x, 0.262), 1.0, ((0.0, 0.0012),)))
    col = g.mix(g.mul(hem, 0.6), col, scale_col(base, 0.45))
    col = g.mix(g.mul(g.smooth(0.6, 0.66, g.noise(lc, 7, 5, 0.6)), 0.25), col, (0.30, 0.24, 0.13), 'MULTIPLY')
    col = g.mix(g.clamp01(g.mul(g.one_minus(ao), 1.5)), col, (0.06, 0.055, 0.045))
    return g.finish(col, g.add(0.9, g.mul(weave, 0.08)), 0.0, g.add(g.mul(weave, 0.5), g.mul(hem, -0.6)), 0.0016, ao)


def sh_canvas(name, R0, t, L2, base=(0.15, 0.13, 0.075)):
    """Rolled sleeping bag (local X = roll axis): waxed canvas shell; on the ends the spiral of shell,
    grey batting and a dull red flannel lining."""
    g = G(new_mat(name))
    lc = g.attr_vec('lc')
    x, y, z = g.sep(lc)
    nz = g.sep(g.geo('Normal'))[2]
    ao = g.ao(0.04)
    weave = g.noise(g.vscale(lc, (700, 700, 700)), 1, 2, 0.5)
    mott = g.noise(lc, 6, 5, 0.65)
    col = g.mix(mott, scale_col(base, 0.75), scale_col(base, 1.25))
    col = g.mix(g.mul(g.smooth(0.3, 0.9, nz), 0.35), col, (0.24, 0.22, 0.15))
    col = g.mix(g.mul(g.smooth(0.62, 0.7, g.noise(lc, 12, 5, 0.6)), 0.5), col, (0.05, 0.04, 0.025))
    r = g.math('SQRT', g.add(g.mul(y, y), g.mul(z, z)))
    th = g.div(g.add(g.math('ARCTAN2', z, y), math.pi), 2 * math.pi)
    sv = g.div(g.sub(g.sub(r, R0 * 0.08), g.mul(th, t)), t)
    f = g.frac(sv)
    flannel = g.smooth(0.40, 0.34, f)
    shell = g.smooth(0.84, 0.88, f)
    gap = g.add(g.smooth(0.09, 0.0, f), g.smooth(0.93, 1.0, f))
    endc = g.mix(g.noise(g.vscale(lc, 300), 1, 3, 0.5), (0.035, 0.034, 0.031), (0.07, 0.067, 0.06))
    endc = g.mix(flannel, endc, g.mix(g.noise(lc, 80, 3, 0.5), (0.09, 0.012, 0.009), (0.15, 0.02, 0.014)))
    endc = g.mix(shell, endc, base)
    endc = g.mix(g.clamp01(gap), endc, (0.02, 0.015, 0.01))
    cap = g.smooth(L2 - 0.022, L2 - 0.012, g.absf(x))
    col = g.mix(cap, col, endc)
    col = g.mix(g.clamp01(g.mul(g.one_minus(ao), 1.3)), col, (0.02, 0.017, 0.01))
    height = g.add(g.mul(weave, 0.5), g.mul(g.mul(cap, gap), -1.5))
    return g.finish(col, g.lerp(cap, g.add(0.78, g.mul(weave, 0.1)), 0.95), 0.0, height, 0.0018, ao)


def sh_leather(name, base=(0.085, 0.04, 0.018)):
    g = G(new_mat(name))
    lc = g.attr_vec('lc')
    ao = g.ao(0.02)
    edge = g.mx(g.edge(0.002, 8), g.smooth(0.25, 0.75, g.convex(0.004)))
    grain = g.noise(g.vscale(lc, 600), 1, 3, 0.6)
    col = g.mix(g.noise(lc, 20, 4, 0.6), scale_col(base, 0.7), scale_col(base, 1.3))
    col = g.mix(g.mul(edge, 0.7), col, (0.20, 0.12, 0.06))
    col = g.mix(g.clamp01(g.one_minus(ao)), col, scale_col(base, 0.3))
    return g.finish(col, g.lerp(edge, g.add(0.5, g.mul(grain, 0.2)), 0.75), 0.0, g.mul(grain, 0.5), 0.0006, ao)


def sh_wool(name, W, Lt):
    """Heavy wool camp blanket in UV space (u across W, v along Lt): heathered loden body, end stripes
    (charcoal / faded ochre / charcoal), blanket-stitched edges, pilling, a darned patch and moth-bitten wear.
    The stripe layout is our own (not any trade pattern)."""
    g = G(new_mat(name))
    u, v, _ = g.sep(g.uv())
    X, Y = g.mul(u, W), g.mul(v, Lt)
    P2 = g.comb(X, Y, 0.0)
    fib = g.noise(g.vscale(P2, 380), 1, 4, 0.7)
    heather = g.noise(g.vscale(P2, 60), 1, 5, 0.6)
    base = g.mix(g.add(g.mul(heather, 0.6), g.mul(fib, 0.4)), (0.028, 0.036, 0.026), (0.085, 0.098, 0.068))
    dEnd = g.mn(Y, g.sub(Lt, Y))
    ch1 = g.mul(g.smooth(0.075, 0.079, dEnd), g.smooth(0.113, 0.109, dEnd))
    och = g.mul(g.smooth(0.125, 0.128, dEnd), g.smooth(0.145, 0.142, dEnd))
    ch2 = g.mul(g.smooth(0.160, 0.164, dEnd), g.smooth(0.184, 0.180, dEnd))
    col = g.mix(g.clamp01(g.add(ch1, ch2)), base, g.mix(fib, (0.010, 0.010, 0.011), (0.03, 0.03, 0.03)))
    col = g.mix(och, col, g.mix(fib, (0.20, 0.12, 0.03), (0.33, 0.22, 0.07)))
    # blanket stitch along every edge
    dEdge = g.mn(dEnd, g.mn(X, g.sub(W, X)))
    along = g.lerp(g.smooth(0.03, 0.02, g.mn(X, g.sub(W, X))), X, Y)
    dash = g.smooth(0.3, 0.45, g.sin(g.mul(along, 2 * math.pi / 0.016)))
    stitch = g.mul(g.smooth(0.016, 0.012, dEdge), g.add(g.mul(dash, 0.7), g.mul(g.smooth(0.004, 0.002, dEdge), 1.0)))
    col = g.mix(g.clamp01(stitch), col, (0.22, 0.17, 0.09))
    # pilling and wear: lighter fuzz where it is handled (near the turned-down end)
    pill = g.mul(g.smooth(0.62, 0.72, g.noise(g.vscale(P2, 140), 1, 3, 0.5)), 0.35)
    col = g.mix(pill, col, (0.11, 0.12, 0.09))
    wear = g.mul(g.smooth(0.35, 0.05, Y), g.smooth(0.5, 0.7, g.noise(g.vscale(P2, 9), 1, 4, 0.6)))
    col = g.mix(g.mul(wear, 0.5), col, (0.10, 0.10, 0.085))
    # a darned patch in slightly different yarn
    dp = g.vmath('LENGTH', g.vmath('SUBTRACT', P2, (0.95, 1.05, 0.0)))
    darn = g.mul(g.smooth(0.045, 0.038, dp), g.smooth(0.3, 0.6, g.sin(g.mul(g.add(X, Y), 2 * math.pi / 0.004))))
    col = g.mix(g.mul(darn, 0.8), col, (0.05, 0.05, 0.045))
    ao = g.ao(0.08)
    height = g.add(g.add(g.mul(fib, 0.6), g.mul(pill, 1.0)), g.mul(stitch, 0.7))
    return g.finish(col, g.add(0.92, g.mul(fib, 0.06)), 0.0, height, 0.0012, ao)


# --- bunk dimensions (Blender: head towards +Y) ---------------------------------------------------
POST = 0.09
PX, PY = 0.425, 0.975                 # post centres
HEAD_H, FOOT_H = 0.86, 0.62
RAIL_Z0, RAIL_Z1 = 0.25, 0.40
SLAT_TOP = 0.392
MAT_X, MAT_Y, MAT_T = 0.39, 0.94, 0.10


def wood_box(name, M, L, w, h, center, axis, rot=None, bevel=0.006, segs=2, rng=None, group='wood', taper=None):
    """Timber with its grain (local X) along `axis` ('x', 'y' or 'z'); w, h the other two sizes."""
    if axis == 'z':
        F = frame(center, z=(1, 0, 0), x=(0, 0, 1))
    elif axis == 'y':
        F = frame(center, z=(0, 0, 1), x=(0, 1, 0))
    else:
        F = frame(center, z=(0, 0, 1), x=(1, 0, 0))
    if rng is not None:
        F = F @ Euler((rng.uniform(-0.6, 0.6) * D2R, rng.uniform(-0.4, 0.4) * D2R, rng.uniform(-0.4, 0.4) * D2R)).to_matrix().to_4x4()
    bm = bm_box(L, w, h)
    if taper:
        # chamfered pyramid end at +X (post tops)
        for vv in bm.verts:
            if vv.co.x > L / 2 - 1e-6:
                vv.co.y *= taper; vv.co.z *= taper
                vv.co.x += 0.012
    return part(name, bm, F, M['wood'], group, bevel=bevel, segs=segs, angle=30)


def build_bunk_frame(M):
    rng = random.Random(21)
    col = []          # simple collision boxes for the cloth (centre, size)
    for sx in (-1, 1):
        for sy, H in ((1, HEAD_H), (-1, FOOT_H)):
            c = (sx * PX + rng.uniform(-0.003, 0.003), sy * PY, (H - 0.012) / 2)
            wood_box(f'post{sx}{sy}', M, H - 0.012, POST, POST, c, 'z', rng=rng, bevel=0.009, segs=2, taper=0.62)
            col.append(((sx * PX, sy * PY, H / 2), (POST, POST, H)))
    for sx in (-1, 1):
        c = (sx * 0.4325, 0, (RAIL_Z0 + RAIL_Z1) / 2)
        wood_box(f'rail{sx}', M, 1.87, 0.045, RAIL_Z1 - RAIL_Z0, c, 'y', rng=rng, bevel=0.007, segs=2)
        col.append((c, (0.045, 1.87, RAIL_Z1 - RAIL_Z0)))
        wood_box(f'cleat{sx}', M, 1.84, 0.025, 0.035, (sx * 0.3975, 0, SLAT_TOP - 0.022 - 0.0175), 'y',
                 bevel=0.003, segs=1)
    for sy in (-1, 1):
        c = (0, sy * PY, (RAIL_Z0 + RAIL_Z1) / 2)
        wood_box(f'endrail{sy}', M, 0.775, 0.045, RAIL_Z1 - RAIL_Z0, c, 'x', rng=rng, bevel=0.007, segs=2)
        col.append((c, (0.775, 0.045, RAIL_Z1 - RAIL_Z0)))
    for k, y in enumerate(np.linspace(-0.85, 0.85, 8)):
        wood_box(f'slat{k}', M, 0.81 + rng.uniform(-0.004, 0.004), 0.10 + rng.uniform(-0.005, 0.005), 0.022,
                 (rng.uniform(-0.003, 0.003), y + rng.uniform(-0.01, 0.01), SLAT_TOP - 0.011), 'x', bevel=0.003,
                 segs=1)
    # headboard: two planks, the top one with a rounded edge; footboard: one plank
    for nm, y, z0, z1 in (('head1', PY, 0.43, 0.605), ('head2', PY, 0.625, 0.805), ('foot1', -PY, 0.43, 0.575)):
        c = (0, y, (z0 + z1) / 2)
        wood_box(nm, M, 0.78, 0.034, z1 - z0, c, 'x', rng=rng, bevel=0.012 if nm == 'head2' else 0.007, segs=3)
        col.append((c, (0.78, 0.034, z1 - z0)))
    # wooden pegs through the joints
    pegs = []
    for sx in (-1, 1):
        for sy in (-1, 1):
            for z in (0.295, 0.358):
                pegs.append(((sx * (PX + POST / 2), sy * PY, z), (sx, 0, 0)))
            ends = (0.315, 0.517, 0.714) if sy > 0 else (0.315, 0.502)
            for z in ends:
                pegs.append(((sx * PX, sy * (PY + POST / 2), z), (0, sy, 0)))
    for i, (p, d) in enumerate(pegs):
        bm, _ = bm_lathe([(0, -0.012), (0.0085, -0.012), (0.0085, 0.0015), (0.007, 0.003), (0, 0.0035)], 8)
        F = frame(Vector(p) + Vector(d) * rng.uniform(-0.0015, 0.001), z=d)
        F = F @ Euler((rng.uniform(-3, 3) * D2R, rng.uniform(-3, 3) * D2R, 0)).to_matrix().to_4x4()
        part(f'peg{i}', bm, F, M['wood'], 'wood', sharp=50)
    return col


def mattress_shape(x, y, w):
    """Top deformation: sag where a body lies, lumpy batting. w = height fraction (0 bottom .. 1 top)."""
    sag = 0.018 * math.exp(-((y + 0.05) / 0.5) ** 2) + 0.008 * math.exp(-((y - 0.42) / 0.18) ** 2)
    sag *= math.exp(-(x / 0.33) ** 2) * 0.85 + 0.15
    lump = 0.003 * bpy_noise(Vector((x * 7, y * 7, 0.3)))
    return (-sag + lump) * w


def bpy_noise(v):
    from mathutils import noise
    return noise.noise(v)


TUFTS = [(x, y) for y in np.linspace(-0.80, 0.80, 8) for x in (-0.25, 0.0, 0.25)]


def build_mattress(M):
    r = 0.034
    xs = dense(-MAT_X, MAT_X, 0.034, edge_steps=(0.004, 0.011, 0.02, 0.03, 0.045))
    ys = dense(-MAT_Y, MAT_Y, 0.038, edge_steps=(0.004, 0.011, 0.02, 0.03, 0.045))
    zs = [0, 0.004, 0.011, 0.02, 0.034, 0.05, 0.066, 0.08, 0.089, 0.096, 0.1]
    zs = [z * MAT_T / 0.1 - MAT_T / 2 for z in zs]
    bm = grid_box(xs, ys, zs)
    hx, hy, hz = MAT_X, MAT_Y, MAT_T / 2
    rc = 0.05                     # plan-view corner radius
    for v in bm.verts:
        p = v.co.copy()
        # round the vertical corners in plan, then the horizontal edges
        qx, qy = max(-hx + rc, min(hx - rc, p.x)), max(-hy + rc, min(hy - rc, p.y))
        d = Vector((p.x - qx, p.y - qy))
        if d.length > 1e-9 and abs(p.x) > hx - rc and abs(p.y) > hy - rc:
            d = d.normalized() * max(abs(p.x - qx), abs(p.y - qy))
            p.x, p.y = qx + d.x, qy + d.y
        inner = Vector((hx - r, hy - r, hz - r))
        q = Vector((max(-inner.x, min(inner.x, p.x)), max(-inner.y, min(inner.y, p.y)), max(-inner.z, min(inner.z, p.z))))
        off = p - q
        if off.length > 1e-9:
            # only round where the offset leaves the box face in two directions (edges)
            n_out = sum(1 for a, b in ((off.x, 1), (off.y, 1), (off.z, 1)) if abs(a) > 1e-9)
            if n_out >= 2:
                p = q + off.normalized() * r
        v.co = p
    # sag, tufts, bulging borders (in place, before moving onto the slats)
    for v in bm.verts:
        x, y, z = v.co
        w = (z + hz) / MAT_T
        dz = mattress_shape(x, y, w)
        for tx, ty in TUFTS:
            d2 = (x - tx) ** 2 + (y - ty) ** 2
            if d2 < 0.0049:
                a = math.atan2(y - ty, x - tx)
                k = math.exp(-d2 / (0.022 ** 2)) * (1 + 0.25 * math.cos(4 * a))
                if w > 0.5:
                    dz -= 0.012 * k * w
                else:
                    dz += 0.006 * k * (1 - w)
        bulge = 0.006 * math.sin(math.pi * max(0, min(1, w)))
        hxn = abs(x) / hx
        hyn = abs(y) / hy
        if hxn > 0.97:
            v.co.x += math.copysign(bulge, x)
        if hyn > 0.985:
            v.co.y += math.copysign(bulge * 0.7, y)
        v.co.z += dz
    ob = part('mattress', bm, frame((0, 0, SLAT_TOP + MAT_T / 2)), M['ticking'], 'soft', sharp=70)
    md = ob.modifiers.new('dec', 'DECIMATE')
    md.ratio = 0.30
    md.use_collapse_triangulate = False
    apply_mods(ob)
    ob.data.polygons.foreach_set('use_smooth', [True] * len(ob.data.polygons))
    set_part_attrs(ob, frame((0, 0, SLAT_TOP + MAT_T / 2)))     # decimation averages lc: recompute it
    # piping along the top seam (follows the deformed edge)
    path = []
    hx2, hy2 = hx - r + r * 0.72, hy - r + r * 0.72
    zc = SLAT_TOP + MAT_T - r + r * 0.70
    rc2 = rc - 0.004
    for cx_, cy_, a0 in ((hx2 - rc2, hy2 - rc2, 0), (-hx2 + rc2, hy2 - rc2, 90), (-hx2 + rc2, -hy2 + rc2, 180),
                         (hx2 - rc2, -hy2 + rc2, 270)):
        for a in np.linspace(a0, a0 + 90, 4):
            path.append(Vector((cx_ + rc2 * math.cos(a * D2R), cy_ + rc2 * math.sin(a * D2R), 0)))
        # sample the straight run that follows (for the sag)
    full = []
    for i in range(len(path)):
        a, b = path[i], path[(i + 1) % len(path)]
        n = max(1, int((b - a).length / 0.09))
        for k in range(n):
            full.append(a.lerp(b, k / n))
    for p in full:
        p.z = zc + mattress_shape(p.x, p.y, 0.85)
    part('piping', bm_tube(full, 0.0042, 5, closed=True), Matrix(), M['ticking'], 'soft', sharp=70)
    return ob


def surface_z(bvh, x, y, z0=2.0):
    hit = bvh.ray_cast(Vector((x, y, z0)), Vector((0, 0, -1)), 5.0)
    return hit[0].z if hit[0] is not None else None


def bvh_of(objs):
    dg = bpy.context.evaluated_depsgraph_get()
    verts, polys = [], []
    for o in objs:
        me = o.evaluated_get(dg).to_mesh()
        off = len(verts)
        verts += [o.matrix_world @ v.co for v in me.vertices]
        polys += [[off + i for i in p.vertices] for p in me.polygons]
        o.evaluated_get(dg).to_mesh_clear()
    return BVHTree.FromPolygons(verts, polys)


def build_pillow(M, mbvh):
    a, b, T = 0.31, 0.20, 0.16
    cx, cy, rot = 0.03, 0.70, 5 * D2R
    nu, nv = 20, 13
    rng = random.Random(5)
    creases = [(rng.uniform(-0.8, 0.8), rng.uniform(-0.8, 0.8), rng.uniform(0, math.pi), rng.uniform(0.25, 0.6))
               for _ in range(7)]
    R2 = Matrix.Rotation(rot, 2)
    bm = bmesh.new()
    top, bot = {}, {}
    def outline(u, v):
        x = a * u * (1 - 0.05 * (1 - v * v))
        y = b * v * (1 - 0.07 * (1 - u * u))
        return x, y
    for i in range(nu + 1):
        for j in range(nv + 1):
            u, v = -1 + 2 * i / nu, -1 + 2 * j / nv
            # concentrate samples towards the seam
            u = math.copysign(abs(u) ** 0.8, u); v = math.copysign(abs(v) ** 0.8, v)
            x, y = outline(u, v)
            h = T / 2 * max(0.0, 1 - abs(u) ** 2.4) ** 0.42 * max(0.0, 1 - abs(v) ** 2.4) ** 0.42
            wpos = R2 @ Vector((x, y))
            wx, wy = cx + wpos.x, cy + wpos.y
            mz = surface_z(mbvh, wx, wy) or 0.48
            base = mz + 0.058
            zb = base - h
            zt = base + h
            if zb < mz + 0.0015:
                zt += (mz + 0.0015 - zb) * 0.75
                zb = mz + 0.0015
            # head hollow with bunched fabric around it, creases, corner ears
            dd = ((x - 0.02) / 0.15) ** 2 + ((y + 0.01) / 0.11) ** 2
            zt -= 0.026 * math.exp(-dd) * (h / (T / 2))
            zt += 0.008 * math.exp(-((math.sqrt(dd) - 1.4) ** 2) / 0.15) * (h / (T / 2))
            for (pu, pv, ang, ln) in creases:
                du, dv = u - pu, v - pv
                along = du * math.cos(ang) + dv * math.sin(ang)
                perp = -du * math.sin(ang) + dv * math.cos(ang)
                if abs(along) < ln:
                    fade = 1 - (along / ln) ** 2
                    zt -= 0.0055 * math.exp(-(perp / 0.05) ** 2) * fade * min(1.0, h / 0.02)
                    zb += 0.002 * math.exp(-(perp / 0.06) ** 2) * fade * min(1.0, h / 0.02)
            zt += 0.002 * bpy_noise(Vector((u * 3, v * 3, 1.7)))
            seam = (i in (0, nu) or j in (0, nv))
            if seam:
                zs_ = (zt + zb) / 2
                top[i, j] = bot[i, j] = bm.verts.new((wx, wy, zs_))
            else:
                top[i, j] = bm.verts.new((wx, wy, zt))
                bot[i, j] = bm.verts.new((wx, wy, zb))
    for i in range(nu):
        for j in range(nv):
            bm.faces.new((top[i, j], top[i + 1, j], top[i + 1, j + 1], top[i, j + 1]))
            bm.faces.new((bot[i, j + 1], bot[i + 1, j + 1], bot[i + 1, j], bot[i, j]))
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-6)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    F = frame((cx, cy, 0.5), (0, 0, rot / D2R))
    ob = part('pillow', bm, Matrix(), M['cotton'], 'soft', sharp=55)
    set_part_attrs(ob, frame((cx, cy, 0.53), (0, 0, rot / D2R)))
    return ob


BL_W, BL_L = 1.30, 1.80


def build_blanket(M, colliders, frames=90):
    """Cloth-simulated wool blanket with its head end folded back. Returns the applied mesh object."""
    W, Lt = BL_W, BL_L
    yf, rf, h0 = 0.36, 0.016, 0.525
    Lb = 0.50                      # length folded back
    y_end = yf - (Lt - Lb - math.pi * rf)
    # v samples: dense around the fold
    s_fold0, s_fold1 = Lb, Lb + math.pi * rf
    ss = set(np.linspace(0, Lt, 56))
    ss |= set(np.linspace(s_fold0 - 0.03, s_fold1 + 0.03, 9))
    ss = sorted(ss)
    us = np.linspace(0, W, 37)
    rot = Matrix.Rotation(-3 * D2R, 3, 'Z')
    shift = Vector((0.015, -0.01, 0))
    bm = bmesh.new()
    uvl = bm.loops.layers.uv.new('UVMap')
    V = []
    rng = random.Random(9)
    for s in ss:
        row = []
        for u in us:
            x = u - W / 2
            yfx = yf + 0.06 * (u / W - 0.5)          # the fold line runs a little askew
            if s < s_fold0:                            # folded-back top layer (free edge at s=0)
                y, z = yfx - (Lb - s), h0 + 2 * rf
            elif s < s_fold1:
                a = (s - s_fold0) / rf
                y, z = yfx + rf * math.sin(a), h0 + rf + rf * math.cos(a)
            else:
                y, z = yfx - (s - s_fold1), h0
            z += 0.002 * rng.uniform(-1, 1)
            p = rot @ Vector((x, y, z)) + shift
            row.append(bm.verts.new(p))
        V.append(row)
    for j in range(len(ss) - 1):
        for i in range(len(us) - 1):
            f = bm.faces.new((V[j][i], V[j][i + 1], V[j + 1][i + 1], V[j + 1][i]))
            for lp, (jj, ii) in zip(f.loops, ((j, i), (j, i + 1), (j + 1, i + 1), (j + 1, i))):
                lp[uvl].uv = (us[ii] / W, ss[jj] / Lt)
    ob = mesh_obj('blanket', bm, M['wool'])
    ob.data.polygons.foreach_set('use_smooth', [True] * len(ob.data.polygons))
    for c in colliders:
        md = c.modifiers.new('col', 'COLLISION')
        c.collision.thickness_outer = 0.004
        c.collision.cloth_friction = 8.0
        c.collision.damping = 0.5
    cl = ob.modifiers.new('cloth', 'CLOTH')
    st = cl.settings
    st.quality = 8
    st.mass = 0.5
    st.air_damping = 2.0
    st.tension_stiffness = st.compression_stiffness = 30
    st.shear_stiffness = 20
    st.bending_stiffness = 4.0
    st.tension_damping = st.compression_damping = st.shear_damping = 8
    st.bending_damping = 1.0
    cs = cl.collision_settings
    cs.collision_quality = 5
    cs.distance_min = 0.004
    cs.use_self_collision = True
    cs.self_distance_min = 0.004
    cs.self_friction = 8
    cs.friction = 8
    cl.point_cache.frame_start = 1
    cl.point_cache.frame_end = frames
    sc = bpy.context.scene
    sc.frame_start, sc.frame_end = 1, frames
    t0 = time.time()
    for f in range(1, frames + 1):
        sc.frame_set(f)
    print(f'  cloth: {frames} frames in {time.time() - t0:.0f}s')
    apply_mods(ob)
    for c in colliders:
        for md in list(c.modifiers):
            if md.type == 'COLLISION':
                c.modifiers.remove(md)
    sc.frame_set(1)
    # a light smooth to remove solver jitter, then a rim so the edges show the cloth's thickness
    md = ob.modifiers.new('sm', 'SMOOTH')
    md.factor = 0.35
    md.iterations = 1
    md = ob.modifiers.new('sol', 'SOLIDIFY')
    md.thickness = 0.0045
    md.offset = -1.0
    md.use_rim_only = True
    md.use_even_offset = True
    apply_mods(ob)
    ob.data.polygons.foreach_set('use_smooth', [True] * len(ob.data.polygons))
    ob.data.set_sharp_from_angle(angle=80 * D2R)
    set_part_attrs(ob, Matrix())
    PARTS.setdefault('blanket', []).append(ob)
    return ob


def build_bedroll(M, bvh):
    """Rolled sleeping bag lying across the foot of the bed, two leather straps with buckles."""
    L2, R0, t = 0.34, 0.098, 0.014
    cy, rz = -0.70, 7 * D2R
    # rest it on whatever is below (blanket over mattress)
    dirx = Vector((math.cos(rz), math.sin(rz), 0))
    hmax = 0.0
    for k in np.linspace(-L2, L2, 9):
        for dy in (-0.04, 0.0, 0.04):
            p = Vector((0, cy, 0)) + dirx * k + Vector((-math.sin(rz), math.cos(rz), 0)) * dy
            z = surface_z(bvh, p.x, p.y)
            if z is not None:
                hmax = max(hmax, z)
    Rout = R0 + t
    cz = hmax + Rout * 0.90
    F = frame((0.02, cy, cz), z=(0, 0, 1), x=(math.cos(rz), math.sin(rz), 0))
    straps = (-0.19, 0.20)
    nth, nx = 24, 10
    xs = list(np.linspace(-L2, L2, nx))
    for sxp in straps:
        xs += [sxp - 0.022, sxp - 0.012, sxp + 0.012, sxp + 0.022]
    xs = sorted(xs)
    def radius(x, th):
        r = R0 + t * th / (2 * math.pi)            # outer layer spirals out to the flap edge
        for sxp in straps:
            r -= 0.009 * math.exp(-((x - sxp) / 0.016) ** 2)
        r *= 1 + 0.03 * math.cos(2 * th + 0.4) + 0.015 * bpy_noise(Vector((x * 6, th, 0.5)))
        return r
    def flat(y, z):
        # flattened where it rests
        if z < -Rout * 0.78:
            z = -Rout * 0.78 + (z + Rout * 0.78) * 0.25
        return y, z
    bm = bmesh.new()
    th0 = -0.6          # flap edge position (around the lower front)
    rows = []
    for x in xs:
        row = []
        for k in range(nth + 1):
            th = 2 * math.pi * k / nth
            r = radius(x, th)
            y, z = flat(r * math.cos(th + th0), r * math.sin(th + th0))
            row.append(bm.verts.new((x, y, z)))
        rows.append(row)
    for a in range(len(xs) - 1):
        for k in range(nth):
            bm.faces.new((rows[a][k], rows[a][k + 1], rows[a + 1][k + 1], rows[a + 1][k]))
        # the step where the outer layer ends (flap edge)
        bm.faces.new((rows[a][nth], rows[a][0], rows[a + 1][0], rows[a + 1][nth]))
    # end caps: polar grid with slightly telescoped layers
    for side, ring in ((-1, rows[0]), (1, rows[-1])):
        x = xs[0] if side < 0 else xs[-1]
        K = 4
        prev = ring
        for kk in range(1, K + 1):
            f = 1 - kk / (K + 0.4)
            cur = []
            for k in range(nth + 1):
                p = ring[k].co
                layer = (f * math.hypot(p.y, p.z)) / t
                bump = 0.004 * math.sin(layer * 2.1 + side) - 0.006 * (1 - f)
                cur.append(bm.verts.new((x + side * bump, p.y * f, p.z * f)))
            for k in range(nth):
                q = (prev[k], prev[k + 1], cur[k + 1], cur[k])
                bm.faces.new(q if side > 0 else tuple(reversed(q)))
            prev = cur
        c = bm.verts.new((x - side * 0.008, 0, 0))
        for k in range(nth):
            q = (prev[k], prev[k + 1], c)
            bm.faces.new(q if side > 0 else tuple(reversed(q)))
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-6)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    part('bedroll', bm, F, M['canvas'], 'soft', sharp=50)
    # straps and buckles
    for i, sxp in enumerate(straps):
        pts = []
        for k in range(25):
            th = 2 * math.pi * k / 24
            r = radius(sxp, th) + 0.0025
            y, z = flat(r * math.cos(th + th0), r * math.sin(th + th0))
            pts.append(F @ Vector((sxp, y, z)))
        part(f'strap{i}', bm_tube(pts[:-1], 0, flat=(0.024, 0.0032), closed=True), Matrix(), M['leather'], 'soft',
             sharp=60)
        # buckle on the upper front, and a short loose tail
        thb = 1.25
        r = radius(sxp, thb - th0) + 0.006
        bp = F @ Vector((sxp, r * math.cos(thb), r * math.sin(thb)))
        nrm = (F.to_3x3() @ Vector((0, math.cos(thb), math.sin(thb)))).normalized()
        outer = [(-0.017, -0.014), (0.017, -0.014), (0.017, 0.014), (-0.017, 0.014)]
        inner = [(-0.013, -0.010), (0.013, -0.010), (0.013, 0.010), (-0.013, 0.010)]
        part(f'buckle{i}', bm_ring_plate(outer, inner, 0.003), frame(bp, z=nrm, x=F.to_3x3() @ Vector((0, -math.sin(thb), math.cos(thb)))),
             M['buckle'], 'soft', bevel=0.0008, segs=1, angle=50)
        tdir = (F.to_3x3() @ Vector((0, -math.sin(thb), math.cos(thb)))).normalized()
        tail = [bp + tdir * 0.012 + nrm * 0.002, bp + tdir * 0.05 + nrm * 0.004, bp + tdir * 0.085 - nrm * 0.01]
        part(f'strtail{i}', bm_tube(tail, 0, flat=(0.024, 0.003)), Matrix(), M['leather'], 'soft', sharp=60)
    return F


def bunk_materials():
    M = {}
    M['wood'] = sh_wood('b_wood', 'aged', ring_freq=95)
    M['ticking'] = sh_ticking('b_ticking')
    M['cotton'] = sh_cotton('b_cotton')
    M['canvas'] = sh_canvas('b_canvas', 0.098, 0.014, 0.34)
    M['leather'] = sh_leather('b_leather')
    M['buckle'] = sh_steel('b_buckle', (0.25, 0.24, 0.22), rust=0.5)
    M['tuft'] = sh_simple('b_tuft', (0.05, 0.055, 0.07), 0.95, var=0.3, scale=400)
    M['wool'] = sh_wool('b_wool', BL_W, BL_L)
    return M


def build_bunk():
    reset()
    random.seed(3)
    M = bunk_materials()
    colboxes = build_bunk_frame(M)
    mat = build_mattress(M)
    mbvh = bvh_of([mat])
    pil = build_pillow(M, mbvh)
    # collision proxy for the frame
    bm = bmesh.new()
    for c, s in colboxes:
        b2 = bm_box(*s)
        bmesh.ops.translate(b2, vec=c, verts=b2.verts)
        me = bpy.data.meshes.new('tmp'); b2.to_mesh(me); b2.free()
        bm.from_mesh(me); bpy.data.meshes.remove(me)
    proxy = mesh_obj('frame_proxy', bm)
    blanket = build_blanket(M, [mat, pil, proxy], frames=90 if not QUICK else 60)
    bpy.data.objects.remove(proxy)
    bvh = bvh_of([mat, blanket, pil])
    build_bedroll(M, bvh)
    # tufts (yarn buttons) only where the mattress is not under the blanket
    bbvh = bvh_of([blanket, pil])
    n = 0
    for tx, ty in TUFTS:
        z = surface_z(mbvh, tx, ty)
        hit = bbvh.ray_cast(Vector((tx, ty, z + 0.003)), Vector((0, 0, 1)), 0.4)
        if hit[0] is None:
            bm2, _ = bm_lathe([(0, -0.004), (0.0085, -0.004), (0.0085, 0.0008), (0.005, 0.0022), (0, 0.0026)], 7)
            part(f'tuft{n}', bm2, frame((tx, ty, z - 0.0005)), M['tuft'], 'soft', sharp=60)
            n += 1
    print('tufts visible', n)
    return dict(blanket=blanket)


def finish_bunk(info):
    wood = join(PARTS['wood'], 'bunk_wood_src')
    soft = join(PARTS['soft'], 'bunk_soft_src')
    blanket = info['blanket']
    print('triangles: wood', tri_count(wood), 'soft', tri_count(soft), 'blanket', tri_count(blanket))
    if not QUICK:
        cycles_setup()
        bake_group(wood, 'bunk_wood', 1024, ss=1, samples=32, metal=False, orm=False, ao_mix=0.6)
        bake_group(soft, 'bunk_soft', 1024, ss=1, samples=32, metal=False, orm=False, ao_mix=0.6,
                   normal_size=512)
        bake_group(blanket, 'bunk_blanket', 1024, ss=1, samples=32, metal=False, orm=False, ao_mix=0.65,
                   keep_uv=True, normal_size=512)
        bpy.data.materials['bunk_blanket'].use_backface_culling = False
    body = join([wood, soft, blanket], 'bunk_body')
    root = empty('bunk', (0, 0, 0), size=0.3)
    body.parent = root
    sp = empty('sleep_point', (0.0, 0.35, 0.60), root)
    print('bunk body triangles:', tri_count(body))
    return [root, body, sp]


if __name__ == '__main__':
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    names = [a for a in argv if a in ('generator', 'bunk')]
    if '--preview' in argv:
        for n in names:
            preview_glb(n)
    else:
        for n in names:
            build_and_export(n)
