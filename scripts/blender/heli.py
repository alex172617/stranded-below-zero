"""
STRANDED: generic, unbranded light utility helicopter (matte black military-style scheme, unarmed and
unmarked), built in Blender.

Runs inside Blender (5.x), driven step by step through the Blender MCP connection or headless:

    blender --background --factory-startup --python scripts/blender/heli.py -- --all

Coordinates (Blender): +Y = nose, +X = starboard (right), +Z = up, ground at z = 0 (skid bottoms).
The glTF exporter turns this into three.js space with the nose towards -Z, as the game expects.

Exported node contract (read by src/world/Helicopter.ts):
  heli            root
  heli_body       fuselage, tail, skids, details, interior
  main_rotor      origin at the hub; spins about its local Y (glTF up)
  tail_rotor      origin at the hub; spins about its local X
  seat_eye        first-person eye point of the rear right passenger seat (intro)
  searchlight     searchlight lens position under the nose

Materials use CC0 textures from Poly Haven (see ASSETS.md); the paint colours are our own.
The design is generic: no manufacturer's shape is reproduced, and it carries no logos,
registration or operator markings.
"""
import bpy, bmesh, math, os, random
import numpy as np
from mathutils import Vector, Matrix
from mathutils.bvhtree import BVHTree

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..')) + os.sep
SRC = ROOT + 'assets-src/heli/'
RAW_GLB = os.environ.get('HELI_OUT', ROOT + 'assets-src/heli/export/heli_utility_raw.glb')
OUT_GLB = ROOT + 'public/assets/models/heli_utility.glb'   # gltfpack output (see DEVELOPMENT.md)
SCENE = 'STRANDED_Heli'
COLL = 'Heli'
TAG = 'stranded_heli'

# Livery and finishes (linear RGB)
# Matte black military-style scheme, unmarked (no insignia, serials or unit markings)
BLACK = (0.016, 0.017, 0.018)       # upper body
BLACK_LOW = (0.026, 0.027, 0.027)   # belly and tail: a slightly greyer, rougher black
DARK = (0.035, 0.038, 0.042)
LINER = (0.075, 0.08, 0.08)


# --------------------------------------------------------------------------
# Scene and object helpers
# --------------------------------------------------------------------------
def work_scene():
    sc = bpy.data.scenes.get(SCENE) or bpy.data.scenes.new(SCENE)
    coll = bpy.data.collections.get(COLL)
    if coll is None:
        coll = bpy.data.collections.new(COLL)
    if coll.name not in sc.collection.children:
        sc.collection.children.link(coll)
    return sc, coll


def clear_collection(coll):
    for o in list(coll.objects):
        me = o.data if o.type == 'MESH' else None
        bpy.data.objects.remove(o)
        if me is not None and me.users == 0:
            bpy.data.meshes.remove(me)


def obj_from_bm(name, bm, coll, mats=()):
    me = bpy.data.meshes.new(name)
    me[TAG] = 1                   # so build_all only ever purges this generator's own meshes
    bm.to_mesh(me)
    bm.free()
    ob = bpy.data.objects.new(name, me)
    coll.objects.link(ob)
    for m in mats:
        me.materials.append(m)
    return ob


def apply_modifiers(ob):
    sc, _ = work_scene()
    vl = sc.view_layers[0]
    dg = vl.depsgraph
    if dg is None:                     # headless: the scene has never been evaluated
        with bpy.context.temp_override(scene=sc, view_layer=vl):
            dg = bpy.context.evaluated_depsgraph_get()
    dg.update()
    ev = ob.evaluated_get(dg)
    me = bpy.data.meshes.new_from_object(ev)
    me[TAG] = 1
    old = ob.data
    ob.modifiers.clear()
    ob.data = me
    me.name = old.name
    if old.users == 0:
        bpy.data.meshes.remove(old)


def boolean(target, cutter, op):
    m = target.modifiers.new('bool', 'BOOLEAN')
    m.operation = op
    m.solver = 'EXACT'
    m.object = cutter
    apply_modifiers(target)


def transfer_normals(ob, src):
    """Custom split normals of ob copied from the nearest surface of src, then applied."""
    for p in ob.data.polygons:
        p.use_smooth = True
    dt = ob.modifiers.new('nrm', 'DATA_TRANSFER')
    dt.object = src
    dt.use_loop_data = True
    dt.data_types_loops = {'CUSTOM_NORMAL'}
    dt.loop_mapping = 'POLYINTERP_NEAREST'
    apply_modifiers(ob)


def join(target, others):
    """Merge other mesh objects into target (keeps materials and custom normals), removing them."""
    bm = bmesh.new()
    bm.from_mesh(target.data)
    mats = list(target.data.materials)
    nrm = [l.normal.copy() for l in target.data.loops] if target.data.has_custom_normals else None
    for o in others:
        me = o.data.copy()
        me.transform(target.matrix_world.inverted() @ o.matrix_world)
        remap = []
        for m in me.materials:
            if m not in mats:
                mats.append(m)
            remap.append(mats.index(m))
        for p in me.polygons:
            p.material_index = remap[p.material_index] if remap else 0
        if nrm is not None:
            nrm += [l.normal.copy() for l in me.loops]
        bm.from_mesh(me)
        bpy.data.meshes.remove(me)
        bpy.data.objects.remove(o)
    me = target.data
    me.materials.clear()          # (clears face material indices too, so do it before to_mesh)
    for m in mats:
        me.materials.append(m)
    bm.to_mesh(me)
    bm.free()
    if nrm is not None and len(nrm) == len(me.loops):
        me.normals_split_custom_set(nrm)


def smooth_by_angle(me, deg=38.0):
    """Smooth shading, with edges sharper than `deg` marked sharp (glTF exporter splits them)."""
    bm = bmesh.new()
    bm.from_mesh(me)
    lim = math.radians(deg)
    for f in bm.faces:
        f.smooth = True
    for e in bm.edges:
        if len(e.link_faces) == 2:
            e.smooth = e.calc_face_angle(0.0) < lim
        else:
            e.smooth = False
    bm.to_mesh(me)
    bm.free()


def box_uv(me, tile=1.5, layer='UVMap'):
    """World-scale box projection (texture tiles every `tile` metres)."""
    bm = bmesh.new()
    bm.from_mesh(me)
    uv = bm.loops.layers.uv.get(layer) or bm.loops.layers.uv.new(layer)
    for f in bm.faces:
        n = f.normal
        ax = max(range(3), key=lambda i: abs(n[i]))
        for lp in f.loops:
            c = lp.vert.co
            if ax == 0:
                u, v = c.y, c.z
            elif ax == 1:
                u, v = c.x, c.z
            else:
                u, v = c.x, c.y
            lp[uv].uv = (u / tile, v / tile)
    bm.to_mesh(me)
    bm.free()


# --------------------------------------------------------------------------
# Lofting
# --------------------------------------------------------------------------
def superellipse_ring(y, w, zb, zt, n_top, n_bot, N, phase=0.0):
    zc, h = (zb + zt) / 2, (zt - zb) / 2
    pts = []
    for k in range(N):
        t = 2 * math.pi * k / N + phase
        c, s = math.cos(t), math.sin(t)
        n = n_top if s >= 0 else n_bot
        x = w * math.copysign(abs(c) ** (2 / n), c)
        z = zc + h * math.copysign(abs(s) ** (2 / n), s)
        pts.append(Vector((x, y, z)))
    return pts


def catmull(keys, y):
    """Catmull-Rom interpolation of station parameter tuples keyed by y (descending or ascending)."""
    ys = [k[0] for k in keys]
    rev = ys[0] > ys[-1]
    if rev:
        keys = keys[::-1]
        ys = ys[::-1]
    y = min(max(y, ys[0]), ys[-1])
    i = max(0, min(len(ys) - 2, int(np.searchsorted(ys, y) - 1)))
    p0, p1, p2, p3 = (keys[max(0, i - 1)], keys[i], keys[i + 1], keys[min(len(keys) - 1, i + 2)])
    t = (y - p1[0]) / max(1e-9, p2[0] - p1[0])
    out = []
    for j in range(1, len(p1)):
        a, b, c, d = p0[j], p1[j], p2[j], p3[j]
        out.append(0.5 * ((2 * b) + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (-a + 3 * b - 3 * c + d) * t ** 3))
    return out


def loft(rings, cap_first=True, cap_last=True, tip_first=None, tip_last=None):
    """Bmesh from rings of equal length. Optional point tips close the ends with fans."""
    bm = bmesh.new()
    vr = [[bm.verts.new(p) for p in r] for r in rings]
    N = len(rings[0])
    for a, b in zip(vr[:-1], vr[1:]):
        for k in range(N):
            bm.faces.new((a[k], a[(k + 1) % N], b[(k + 1) % N], b[k]))
    for ring, tip, cap, first in ((vr[0], tip_first, cap_first, True), (vr[-1], tip_last, cap_last, False)):
        if tip is not None:
            tv = bm.verts.new(tip)
            for k in range(N):
                f = (ring[(k + 1) % N], ring[k], tv) if first else (ring[k], ring[(k + 1) % N], tv)
                bm.faces.new(f)
        elif cap:
            bm.faces.new(ring[::-1] if first else ring)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return bm


def prism_x(poly_yz, x0, x1):
    """Closed prism: polygon in the (y, z) plane extruded along X from x0 to x1."""
    bm = bmesh.new()
    a = [bm.verts.new((x0, y, z)) for y, z in poly_yz]
    b = [bm.verts.new((x1, y, z)) for y, z in poly_yz]
    n = len(poly_yz)
    for k in range(n):
        bm.faces.new((a[k], a[(k + 1) % n], b[(k + 1) % n], b[k]))
    bm.faces.new(a[::-1])
    bm.faces.new(b)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return bm


def rounded_rect(y0, y1, z0, z1, r, seg=5):
    pts = []
    for (cy, cz, a0) in ((y1 - r, z1 - r, 0), (y0 + r, z1 - r, 90), (y0 + r, z0 + r, 180), (y1 - r, z0 + r, 270)):
        for i in range(seg + 1):
            a = math.radians(a0 + 90 * i / seg)
            pts.append((cy + r * math.cos(a), cz + r * math.sin(a)))
    return pts


# --------------------------------------------------------------------------
# Materials
# --------------------------------------------------------------------------
def tex(name, noncolor, size=None):
    """Source texture; with `size`, an in-memory downscaled copy packed into the .blend."""
    key = f'heli:{name}' if size is None else name.replace('_1k.jpg', f'_{size}')
    im = bpy.data.images.get(key)
    if im is not None:
        return im
    im = bpy.data.images.load(SRC + name, check_existing=False)
    if size is not None:
        im.scale(size, size)                       # in memory only; the file on disk is untouched
        px = np.empty(size * size * 4, np.float32)
        im.pixels.foreach_get(px)
        bpy.data.images.remove(im)
        im = bpy.data.images.new(key, size, size, alpha=False)
        im.pixels.foreach_set(px)
        im.file_format = 'PNG' if noncolor else 'JPEG'
        im.pack()
    im.name = key
    im.colorspace_settings.name = 'Non-Color' if noncolor else 'sRGB'
    return im


def gltf_output_group():
    g = bpy.data.node_groups.get('glTF Material Output')
    if g is None:
        g = bpy.data.node_groups.new('glTF Material Output', 'ShaderNodeTree')
        g.interface.new_socket('Occlusion', in_out='INPUT', socket_type='NodeSocketFloat')
    return g


def material(name, color=None, texset=None, rough=0.5, metal=0.0, use_diffuse=False, tile_scale=1.0,
             emission=None, alpha=None, normal_strength=1.0, double_sided=False, tex_size=None, use_arm=True):
    """Principled material. `texset` (Poly Haven id) supplies normal + ARM (AO/rough/metal); its diffuse
    is used only if `use_diffuse` (else `color` is the base colour, i.e. our own paint)."""
    m = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    nt.nodes.clear()
    L = nt.links.new
    out = nt.nodes.new('ShaderNodeOutputMaterial')
    b = nt.nodes.new('ShaderNodeBsdfPrincipled')
    L(b.outputs[0], out.inputs['Surface'])
    b.inputs['Roughness'].default_value = rough
    b.inputs['Metallic'].default_value = metal
    if color is not None:
        b.inputs['Base Color'].default_value = (*color, 1)
    if texset:
        uvn = None
        if tile_scale != 1.0:
            uvn = nt.nodes.new('ShaderNodeMapping')
            uvn.inputs['Scale'].default_value = (tile_scale, tile_scale, 1)
            L(nt.nodes.new('ShaderNodeUVMap').outputs['UV'], uvn.inputs['Vector'])
        def tnode(fname, nc):
            t = nt.nodes.new('ShaderNodeTexImage')
            t.image = tex(fname, nc, tex_size)
            if uvn:
                L(uvn.outputs['Vector'], t.inputs['Vector'])
            return t
        n = tnode(f'{texset}_nor_gl_1k.jpg', True)
        nm = nt.nodes.new('ShaderNodeNormalMap')
        nm.inputs['Strength'].default_value = normal_strength
        L(n.outputs['Color'], nm.inputs['Color'])
        L(nm.outputs['Normal'], b.inputs['Normal'])
    if texset and use_arm:
        a = tnode(f'{texset}_arm_1k.jpg', True)
        sep = nt.nodes.new('ShaderNodeSeparateColor')
        L(a.outputs['Color'], sep.inputs['Color'])
        L(sep.outputs['Green'], b.inputs['Roughness'])
        L(sep.outputs['Blue'], b.inputs['Metallic'])
        grp = nt.nodes.new('ShaderNodeGroup')
        grp.node_tree = gltf_output_group()
        L(sep.outputs['Red'], grp.inputs['Occlusion'])
        if use_diffuse:
            d = tnode(f'{texset}_Diffuse_1k.jpg', False)
            if color is not None:
                mix = nt.nodes.new('ShaderNodeMix'); mix.data_type = 'RGBA'; mix.blend_type = 'MULTIPLY'
                mix.inputs['Factor'].default_value = 1.0
                L(d.outputs['Color'], mix.inputs['A'])
                mix.inputs['B'].default_value = (*color, 1)
                L(mix.outputs['Result'], b.inputs['Base Color'])
            else:
                L(d.outputs['Color'], b.inputs['Base Color'])
    if emission is not None:
        b.inputs['Emission Color'].default_value = (*emission[0], 1)
        b.inputs['Emission Strength'].default_value = emission[1]
    if alpha is not None:
        b.inputs['Alpha'].default_value = alpha
        try:
            m.surface_render_method = 'BLENDED'
        except Exception:
            pass
    m.use_backface_culling = not double_sided
    return m


def materials():
    M = {}
    # paint: the plate's normal map only (panel dents); constant matte roughness, not metallic
    M['paint'] = material('Heli_Paint_Black', BLACK, 'blue_metal_plate', rough=0.58, normal_strength=0.5, use_arm=False)
    M['stripe'] = material('Heli_Paint_Black_Low', BLACK_LOW, 'blue_metal_plate', rough=0.68, normal_strength=0.5, use_arm=False)
    M['tip'] = material('Heli_Blade_Tip', (0.20, 0.20, 0.19), rough=0.5)
    M['dark'] = material('Heli_Dark_Metal', DARK, 'blue_metal_plate', normal_strength=0.35)
    M['liner'] = material('Heli_Interior_Liner', LINER, rough=0.8)
    M['glass'] = material('Heli_Glass', (0.012, 0.016, 0.014), rough=0.04, alpha=0.42, double_sided=True)
    M['floor'] = material('Heli_Floor_Rubber', None, 'rubber_tiles', use_diffuse=True, tile_scale=2.0)
    M['seat'] = material('Heli_Seat_Fabric', (0.09, 0.10, 0.065), 'denim_fabric_04', rough=0.9, tile_scale=3.0, tex_size=512)
    M['tread'] = material('Heli_Step_Tread', (0.55, 0.55, 0.55), 'metal_plate', use_diffuse=True, tile_scale=3.0, tex_size=512)
    M['metal'] = material('Heli_Bare_Metal', (0.42, 0.42, 0.43), rough=0.38, metal=1.0)
    M['rubber'] = material('Heli_Black_Rubber', (0.018, 0.018, 0.02), rough=0.75)
    M['exhaust'] = material('Heli_Exhaust', (0.06, 0.05, 0.045), rough=0.55, metal=0.8)
    M['panel'] = material('Heli_Instrument_Panel', (0.02, 0.022, 0.024), rough=0.55)
    M['screen'] = material('Heli_Screen', (0.01, 0.012, 0.012), rough=0.15, emission=((0.10, 0.22, 0.16), 0.9))
    M['lens'] = material('Heli_Lamp_Lens', (0.9, 0.9, 0.85), rough=0.05, emission=((1.0, 0.95, 0.85), 0.4))
    M['nav_red'] = material('Heli_Nav_Red', (0.6, 0.02, 0.02), rough=0.2, emission=((1.0, 0.05, 0.03), 2.0))
    M['nav_green'] = material('Heli_Nav_Green', (0.02, 0.5, 0.1), rough=0.2, emission=((0.05, 1.0, 0.25), 2.0))
    M['suit'] = material('Heli_Flight_Suit', (0.10, 0.11, 0.075), 'denim_fabric_04', tile_scale=4.0, tex_size=512)
    M['helmet'] = material('Heli_Helmet', (0.07, 0.075, 0.06), rough=0.45)
    M['visor'] = material('Heli_Visor', (0.01, 0.01, 0.012), rough=0.05, metal=0.6)
    return M


# --------------------------------------------------------------------------
# 1. Fuselage shell with window openings, glass and interior liner
# --------------------------------------------------------------------------
# (y, half width, z bottom, z top, superellipse exponent top, bottom)
FUSELAGE = [
    (2.60, 0.10, 1.02, 1.20, 2.2, 2.2),
    (2.50, 0.36, 0.86, 1.40, 2.2, 2.4),
    (2.30, 0.63, 0.70, 1.74, 2.3, 2.6),
    (2.00, 0.83, 0.61, 2.02, 2.4, 2.9),
    (1.55, 0.93, 0.575, 2.22, 2.6, 3.2),
    (1.00, 0.97, 0.56, 2.32, 2.8, 3.4),
    (0.20, 0.98, 0.56, 2.35, 2.9, 3.4),
    (-0.70, 0.97, 0.57, 2.35, 2.9, 3.4),
    (-1.30, 0.90, 0.66, 2.34, 2.8, 3.2),
    (-1.85, 0.70, 0.92, 2.30, 2.6, 2.8),
    (-2.35, 0.48, 1.25, 2.22, 2.4, 2.5),
    (-2.70, 0.36, 1.45, 2.12, 2.2, 2.3),
]
RING_N = 56


def fuselage_rings(step=0.1):
    y0, y1 = FUSELAGE[0][0], FUSELAGE[-1][0]
    n = int(round((y0 - y1) / step))
    rings = []
    for i in range(n + 1):
        y = y0 + (y1 - y0) * i / n
        w, zb, zt, nt_, nb = catmull(FUSELAGE, y)
        rings.append(superellipse_ring(y, w, zb, zt, nt_, nb, RING_N, phase=math.pi / RING_N))
    return rings


def zlow(y):   # windshield lower edge
    return float(np.interp(y, [1.30, 1.7, 2.1, 2.35, 2.47], [1.30, 1.20, 1.12, 1.14, 1.21]))


def zhigh(y):  # windshield upper edge
    return float(np.interp(y, [1.30, 1.6, 2.0, 2.3, 2.47], [2.10, 2.10, 1.96, 1.62, 1.35]))


def window_cutters(coll):
    """Prism cutters (one object) for windshield, chin windows and door windows, both sides."""
    bm_all = bmesh.new()
    ws = [(y, zlow(y)) for y in np.linspace(1.30, 2.47, 16)] + [(y, zhigh(y)) for y in np.linspace(2.47, 1.30, 16)]
    shapes = [
        (ws, 0.035, 1.6),                                        # windshield panes (centre post between)
        (rounded_rect(1.86, 2.36, 0.76, 1.00, 0.08), 0.13, 1.6),  # chin windows
        (rounded_rect(0.50, 1.18, 1.30, 2.08, 0.13), 0.55, 1.6),  # front door windows
        (rounded_rect(-0.92, 0.36, 1.30, 2.05, 0.13), 0.55, 1.6),  # rear door windows
    ]
    for poly, x0, x1 in shapes:
        for side in (1, -1):
            a, b = (x0, x1) if side > 0 else (-x1, -x0)
            pbm = prism_x([(y, z) for y, z in poly], a, b)
            tmp = bpy.data.meshes.new('tmp')
            pbm.to_mesh(tmp)
            pbm.free()
            bm_all.from_mesh(tmp)
            bpy.data.meshes.remove(tmp)
    return obj_from_bm('cutters', bm_all, coll)


LIVERY_Y = [-2.8, -1.3, 0.5, 2.0, 2.35, 2.75]
LIVERY_Z = [1.60, 1.12, 1.02, 0.98, 1.00, 1.14]


def livery_index(c):
    """0 upper black, 1 lower (greyer, rougher) black: split along a line rising towards the tail and the chin."""
    return 1 if c.z < float(np.interp(c.y, LIVERY_Y, LIVERY_Z)) else 0


def cut_livery(bm):
    """Split faces along the paint line (planes parallel to X), so the colour edge is crisp."""
    for (y0, z0), (y1, z1) in zip(zip(LIVERY_Y, LIVERY_Z), zip(LIVERY_Y[1:], LIVERY_Z[1:])):
        n = Vector((0, -(z1 - z0), y1 - y0)).normalized()
        lo, hi = min(y0, y1), max(y0, y1)
        geom = [f for f in bm.faces if any(lo - 0.01 <= v.co.y <= hi + 0.01 for v in f.verts)]
        geom = geom + list({e for f in geom for e in f.edges}) + list({v for f in geom for v in f.verts})
        bmesh.ops.bisect_plane(bm, geom=geom, plane_co=(0, y0, z0), plane_no=n)
    return bm


def build_fuselage(coll, M):
    rings = fuselage_rings()
    tip = Vector((0, FUSELAGE[0][0] + 0.03, 1.11))
    shell = obj_from_bm('fuselage', cut_livery(loft(rings, tip_first=tip, cap_last=True)), coll)
    cut = window_cutters(coll)
    glass = shell.copy()
    glass.data = shell.data.copy()
    glass.name = 'glass'
    coll.objects.link(glass)
    ref_ob = shell.copy()
    ref_ob.data = shell.data.copy()
    ref_ob.name = 'fuselage_ref'
    coll.objects.link(ref_ob)
    smooth_by_angle(ref_ob.data, 180)
    rbm = bmesh.new()
    rbm.from_mesh(shell.data)
    ref = BVHTree.FromBMesh(rbm)
    rbm.free()
    boolean(shell, cut, 'DIFFERENCE')
    boolean(glass, cut, 'INTERSECT')
    # keep only the glass faces lying on the original skin (drop the cutter walls inside the cabin)
    # (the exact solver treats the skin as a solid, so it also leaves cutter walls inside the cabin)
    for ob in (glass, shell):
        bm = bmesh.new()
        bm.from_mesh(ob.data)
        drop = [f for f in bm.faces if ref.find_nearest(f.calc_center_median())[3] > 0.004]
        bmesh.ops.delete(bm, geom=drop, context='FACES')
        bm.to_mesh(ob.data)
        bm.free()
    bpy.data.objects.remove(cut)
    # livery
    me = shell.data
    me.materials.clear()          # booleans leave an empty slot behind
    for m in (M['paint'], M['stripe'], M['liner'], M['liner']):   # slots 2, 3: inner skin of 0, 1
        me.materials.append(m)
    idx = [livery_index(p.center) for p in me.polygons]
    me.polygons.foreach_set('material_index', idx)
    box_uv(me, 1.6)
    # inner wall: a solidified copy minus its outer faces (material slots 2, 3 are inner + rim)
    inner = shell.copy()
    inner.data = me.copy()
    inner.name = 'fuselage_inner'
    coll.objects.link(inner)
    sol = inner.modifiers.new('skin', 'SOLIDIFY')
    sol.thickness = 0.03
    sol.offset = -1.0
    sol.use_rim = True
    sol.material_offset = 2       # inner faces -> liner
    sol.material_offset_rim = 2
    apply_modifiers(inner)
    bm = bmesh.new()
    bm.from_mesh(inner.data)
    bmesh.ops.delete(bm, geom=[f for f in bm.faces if f.material_index < 2], context='FACES')
    bm.to_mesh(inner.data)
    bm.free()
    smooth_by_angle(inner.data, 50)
    # outer skin: the boolean leaves long n-gons that shade badly, so take the normals of the
    # uncut analytic surface instead
    transfer_normals(shell, ref_ob)
    join(shell, [inner])
    glass.data.materials.clear()
    glass.data.materials.append(M['glass'])
    box_uv(glass.data, 1.6)
    smooth_by_angle(glass.data, 60)
    bpy.data.objects.remove(ref_ob)
    return shell, glass


# --------------------------------------------------------------------------
# Shape helpers (all return bmesh)
# --------------------------------------------------------------------------
def spline(points, per_seg=6):
    """Uniform Catmull-Rom through points (end points kept)."""
    P = [Vector(p) for p in points]
    if len(P) < 3:
        return P
    out = []
    for i in range(len(P) - 1):
        p0, p1, p2, p3 = P[max(0, i - 1)], P[i], P[i + 1], P[min(len(P) - 1, i + 2)]
        for s in range(per_seg):
            t = s / per_seg
            out.append(0.5 * ((2 * p1) + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t
                              + (-p0 + 3 * p1 - 3 * p2 + p3) * t ** 3))
    out.append(P[-1])
    return out


def tube(path, r, n=12, caps=True, r_fn=None):
    """Circle swept along a polyline with parallel-transport frames."""
    pts = [Vector(p) for p in path]
    m = len(pts)
    T = [(pts[min(i + 1, m - 1)] - pts[max(i - 1, 0)]).normalized() for i in range(m)]
    a = Vector((0, 0, 1)) if abs(T[0].z) < 0.9 else Vector((1, 0, 0))
    N = (a - T[0] * a.dot(T[0])).normalized()
    rings = []
    for i, p in enumerate(pts):
        N = (N - T[i] * N.dot(T[i])).normalized()
        B = T[i].cross(N)
        rr = r_fn(i / (m - 1)) if r_fn else r
        rings.append([p + (N * math.cos(2 * math.pi * k / n) + B * math.sin(2 * math.pi * k / n)) * rr
                      for k in range(n)])
    return loft(rings, cap_first=caps, cap_last=caps)


def cyl(p0, p1, r, n=16, caps=True):
    return tube([p0, p1], r, n, caps)


def ellipsoid(center, radii, u=16, v=10, rot=None):
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=u, v_segments=v, radius=1.0)
    S = Matrix.Diagonal((*radii, 1.0))
    R = rot.to_4x4() if rot is not None else Matrix.Identity(4)
    bmesh.ops.transform(bm, matrix=Matrix.Translation(center) @ R @ S, verts=bm.verts)
    return bm


def rbox(center, size, bevel=0.01, seg=2, rot=None):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.scale(bm, vec=size, verts=bm.verts)
    if bevel > 0:
        bmesh.ops.bevel(bm, geom=list(bm.edges), offset=bevel, segments=seg, profile=0.5, affect='EDGES')
    R = rot.to_4x4() if rot is not None else Matrix.Identity(4)
    bmesh.ops.transform(bm, matrix=Matrix.Translation(center) @ R, verts=bm.verts)
    return bm


def airfoil(chord, t, n=10):
    """Closed symmetric NACA-style loop (u from the leading edge, v thickness): TE, upper, LE, lower."""
    xs = [(1 - math.cos(math.pi * i / n)) / 2 for i in range(n + 1)]
    yt = lambda x: 5 * t * (0.2969 * math.sqrt(x) - 0.1260 * x - 0.3516 * x * x + 0.2843 * x ** 3 - 0.1036 * x ** 4)
    upper = [(x * chord, max(yt(x), 0.0006) * chord) for x in reversed(xs)]
    lower = [(x * chord, -max(yt(x), 0.0006) * chord) for x in xs[1:-1]]
    return upper + lower


def merge(*bms):
    out = bmesh.new()
    for b in bms:
        tmp = bpy.data.meshes.new('tmp')
        b.to_mesh(tmp)
        b.free()
        out.from_mesh(tmp)
        bpy.data.meshes.remove(tmp)
    return out


def part(coll, name, bm, mat, smooth=40, uv=1.0, mat_fn=None, mats=None):
    """Object from bmesh with one material (or per-face via mat_fn(center) -> index into mats)."""
    ob = obj_from_bm(name, bm, coll)
    me = ob.data
    if mat_fn is not None:
        for m in mats:
            me.materials.append(m)
        me.polygons.foreach_set('material_index', [mat_fn(p.center) for p in me.polygons])
    else:
        me.materials.append(mat)
    box_uv(me, uv)
    smooth_by_angle(me, smooth)
    return ob


def section_halfwidth(y, z):
    """Half width of the fuselage skin at (y, z), from the station table (0 outside)."""
    w, zb, zt, nt_, nb = catmull(FUSELAGE, y)
    zc, h = (zb + zt) / 2, (zt - zb) / 2
    d = abs(z - zc) / h
    if d >= 1:
        return 0.0
    n = nt_ if z >= zc else nb
    return w * (1 - d ** n) ** (1 / n)


# --------------------------------------------------------------------------
# 2. Tail boom, stabiliser, fins, tail rotor
# --------------------------------------------------------------------------
BOOM = [(-2.20, 0.33, 1.80), (-3.40, 0.29, 1.84), (-5.00, 0.22, 1.90), (-6.60, 0.165, 1.96), (-7.45, 0.14, 1.99)]
TAIL_HUB = Vector((-0.23, -7.42, 2.66))
TAIL_R = 0.80


def tail_livery(c):
    return 1 if c.y < -6.72 else 0


def build_tail(coll, M):
    parts = []
    rings = []
    for i in range(41):
        y = BOOM[0][0] + (BOOM[-1][0] - BOOM[0][0]) * i / 40
        r, zc = catmull([(b[0], b[1], b[2]) for b in BOOM], y)
        rings.append(superellipse_ring(y, r, zc - r, zc + r, 2.0, 2.0, 24))
    tip = Vector((0, BOOM[-1][0] - 0.08, BOOM[-1][2]))
    parts.append(loft(rings, cap_first=True, tip_last=tip))
    # horizontal stabiliser with endplates
    ys, zs = -6.02, 1.97
    sect = lambda x, c, t: [Vector((x, ys + c * 0.3 - u, zs + v)) for u, v in airfoil(c, t)]
    parts.append(loft([sect(-1.02, 0.36, 0.12), sect(-0.5, 0.42, 0.12), sect(0, 0.44, 0.12),
                       sect(0.5, 0.42, 0.12), sect(1.02, 0.36, 0.12)]))
    for sx in (1, -1):
        ep = lambda z, c: [Vector((sx * 1.03 + v * 0.8, ys + c * 0.35 - u - (z - zs) * 0.35, z)) for u, v in airfoil(c, 0.10)]
        parts.append(loft([ep(zs - 0.16, 0.32), ep(zs, 0.40), ep(zs + 0.26, 0.30)]))
    # vertical fin (swept), above and below the boom end
    fin = lambda z, c, y0: [Vector((v, y0 - u, z)) for u, v in airfoil(c, 0.11)]
    parts.append(loft([fin(1.92, 0.95, -6.62), fin(2.30, 0.80, -6.98), fin(2.75, 0.55, -7.35),
                       fin(3.02, 0.40, -7.58)]))
    parts.append(loft([fin(2.02, 0.72, -6.80), fin(1.70, 0.50, -7.12), fin(1.48, 0.34, -7.34)]))
    # tail rotor gearbox fairing on the left of the fin
    parts.append(ellipsoid((-0.07, -7.42, 2.66), (0.10, 0.16, 0.13), 16, 10))
    body = part(coll, 'tail', merge(*parts), None, 35, 1.6, tail_livery, [M['paint'], M['stripe']])
    # tail skid guard (tube) under the ventral fin
    skid = part(coll, 'tail_skid', tube(spline([(0, -7.0, 1.62), (0, -7.30, 1.44), (0, -7.62, 1.43),
                                                (0, -7.74, 1.50)], 5), 0.016, 8), M['metal'])
    # nav lights on the endplate tips (left red, right green), white tail light
    navs = [part(coll, 'nav_left', ellipsoid((-1.04, ys + 0.04, zs + 0.29), (0.025, 0.05, 0.025), 10, 6), M['nav_red']),
            part(coll, 'nav_right', ellipsoid((1.04, ys + 0.04, zs + 0.29), (0.025, 0.05, 0.025), 10, 6), M['nav_green']),
            part(coll, 'tail_light', ellipsoid((0, -7.53, 1.99), (0.03, 0.03, 0.03), 10, 6), M['lens'])]
    return [body, skid] + navs


def build_tail_rotor(coll, M):
    bms = []
    for k in range(2):
        a = math.pi * k
        rings = []
        for r, c, t in ((0.07, 0.07, 0.30), (0.16, 0.12, 0.14), (0.45, 0.13, 0.11), (0.76, 0.12, 0.10), (0.80, 0.09, 0.10)):
            th = math.radians(6.0)
            rot = Matrix.Rotation(a, 3, 'X')
            ring = []
            for u, v in airfoil(c, t, 8):
                # blade along local Z in the Y-Z plane (spins about X): chord along Y, thickness along X
                py, px = c * 0.25 - u, v
                px, py = px * math.cos(th) + py * math.sin(th), -px * math.sin(th) + py * math.cos(th)
                ring.append(rot @ Vector((px, py, r)))
            rings.append(ring)
        bms.append(loft(rings))
    bms.append(cyl((0.17, 0, 0), (-0.02, 0, 0), 0.045, 16))      # shaft from the gearbox
    bms.append(ellipsoid((-0.03, 0, 0), (0.04, 0.05, 0.05), 12, 8))   # spinner
    ob = part(coll, 'tail_rotor', merge(*bms), M['dark'], 40, 0.5,
              lambda c: 1 if c.length > 0.66 else 0, [M['dark'], M['tip']])
    ob.location = TAIL_HUB
    return ob


# --------------------------------------------------------------------------
# 3. Engine cowling, mast, exhaust; main rotor
# --------------------------------------------------------------------------
COWL = [(1.12, 0.22, 2.18, 2.30), (0.85, 0.52, 2.16, 2.60), (0.35, 0.65, 2.14, 2.80), (-0.60, 0.67, 2.14, 2.85),
        (-1.60, 0.60, 2.12, 2.80), (-2.35, 0.44, 2.00, 2.58), (-3.05, 0.29, 1.92, 2.24), (-3.30, 0.24, 1.92, 2.15)]
HUB = Vector((0.0, 0.20, 3.34))
ROTOR_R = 5.35


def build_cowling(coll, M):
    rings = []
    for i in range(45):
        y = COWL[0][0] + (COWL[-1][0] - COWL[0][0]) * i / 44
        w, zb, zt = catmull(COWL, y)
        rings.append(superellipse_ring(y, w, zb, zt, 2.7, 3.5, 40))
    cowl = obj_from_bm('cowling', loft(rings, tip_first=Vector((0, 1.17, 2.22)), tip_last=Vector((0, -3.36, 2.03))), coll)
    cowl.data.materials.append(M['paint'])
    # side intake recesses: the exact boolean carries the cutter's dark material into the recess
    cut = obj_from_bm('cowl_cut', merge(*[prism_x(rounded_rect(-0.62, 0.18, 2.42, 2.66, 0.07), a, b)
                                          for a, b in ((0.60, 1.0), (-1.0, -0.60))]), coll, [M['dark']])
    boolean(cowl, cut, 'DIFFERENCE')
    bpy.data.objects.remove(cut)
    box_uv(cowl.data, 1.6)
    smooth_by_angle(cowl.data, 35)
    out = [cowl]
    bms = []
    # intake grille bars
    for sx in (1, -1):
        for z in np.linspace(2.46, 2.62, 5):
            x = sx * (section_cowl(-0.22, z) - 0.035)
            bms.append(cyl((x, 0.14, z), (x, -0.58, z), 0.008, 6))
    out.append(part(coll, 'grille', merge(*bms), M['metal']))
    # exhaust (right side, angled up and aft)
    out.append(part(coll, 'exhaust', tube(spline([(0.26, -1.90, 2.50), (0.36, -2.22, 2.58), (0.42, -2.52, 2.66)], 4),
                                          0.085, 18), M['exhaust']))
    out.append(part(coll, 'exhaust_lip', cyl((0.42, -2.52, 2.66), (0.43, -2.56, 2.67), 0.075, 18), M['rubber']))
    # mast fairing on the cowling and anti-collision beacons
    out.append(part(coll, 'mast_base', cyl((HUB.x, HUB.y, 2.78), (HUB.x, HUB.y, 2.95), 0.16, 24), M['dark']))
    out.append(part(coll, 'beacon_top', ellipsoid((0, -2.85, 2.29), (0.045, 0.045, 0.05), 12, 6), M['nav_red']))
    out.append(part(coll, 'beacon_belly', ellipsoid((0, -0.80, 0.56), (0.05, 0.05, 0.04), 12, 6), M['nav_red']))
    return out


def section_cowl(y, z):
    w, zb, zt = catmull(COWL, y)
    zc, h = (zb + zt) / 2, (zt - zb) / 2
    d = min(0.999, abs(z - zc) / h)
    n = 2.7 if z >= zc else 3.5
    return w * (1 - d ** n) ** (1 / n)


def build_main_rotor(coll, M):
    bms = []
    stations = [(0.42, 0.15, 0.32, 0.00), (0.62, 0.20, 0.20, 0.00), (0.90, 0.30, 0.12, 0.00), (1.5, 0.30, 0.12, 0.0),
                (2.5, 0.30, 0.12, 0.0), (3.5, 0.30, 0.12, 0.0), (4.5, 0.30, 0.12, 0.0), (5.05, 0.29, 0.12, 0.0),
                (5.25, 0.24, 0.12, 0.035), (5.35, 0.12, 0.10, 0.09)]
    for k in range(3):
        rot = Matrix.Rotation(2 * math.pi * k / 3, 3, 'Z')
        rings = []
        for r, c, t, sweep in stations:
            th = math.radians(6.0 - 8.0 * (r - 0.4) / (ROTOR_R - 0.4))   # linear twist
            droop = -0.0042 * r * r
            ring = []
            for u, v in airfoil(c, t, 10):
                y, z = c * 0.25 - u - sweep, v
                y, z = y * math.cos(th) - z * math.sin(th), y * math.sin(th) + z * math.cos(th)
                ring.append(rot @ Vector((r, y, z + droop)))
            rings.append(ring)
        bms.append(loft(rings))
        # blade grip and pitch link
        bms.append(cyl(rot @ Vector((0.14, 0, 0)), rot @ Vector((0.50, 0, 0)), 0.055, 12))
        bms.append(cyl(rot @ Vector((0.18, 0.10, -0.30)), rot @ Vector((0.30, 0.12, -0.02)), 0.012, 6))
    bms.append(cyl((0, 0, -0.10), (0, 0, 0.08), 0.22, 24))            # hub plate
    bms.append(ellipsoid((0, 0, 0.09), (0.15, 0.15, 0.09), 20, 8))     # hub cap
    bms.append(cyl((0, 0, -0.62), (0, 0, -0.10), 0.07, 16))           # mast
    bms.append(cyl((0, 0, -0.38), (0, 0, -0.30), 0.24, 24))           # swashplate
    ob = part(coll, 'main_rotor', merge(*bms), None, 40, 0.6,
              lambda c: 1 if math.hypot(c.x, c.y) > 4.95 else (2 if math.hypot(c.x, c.y) < 0.6 else 0),
              [M['dark'], M['tip'], M['exhaust']])   # hub and swashplate in dark burnished metal
    ob.location = HUB
    return ob


# --------------------------------------------------------------------------
# 4. Landing skids, steps, searchlight, hoist, antennas, door seams
# --------------------------------------------------------------------------
SKID_X = 1.12
SKID_Z = 0.055


def build_skids(coll, M):
    bms = []
    for sx in (1, -1):
        x = sx * SKID_X
        bms.append(tube(spline([(x, -1.62, SKID_Z), (x, 1.40, SKID_Z), (x, 1.72, SKID_Z + 0.06),
                                (x, 1.92, SKID_Z + 0.24), (x, 1.98, SKID_Z + 0.40)], 6), 0.045, 14))
        bms.append(ellipsoid((x, -1.62, SKID_Z), (0.045, 0.03, 0.045), 14, 6))
    for y in (1.05, -0.95):
        half = [(SKID_X, SKID_Z), (1.09, 0.22), (1.00, 0.40), (0.82, 0.51), (0.50, 0.535), (0.0, 0.535)]
        pts = [(x, z) for x, z in half] + [(-x, z) for x, z in reversed(half[:-1])]
        bms.append(tube(spline([(x, y, z) for x, z in pts], 4), 0.042, 14))
        for sx in (1, -1):
            bms.append(cyl((sx * 0.58, y, 0.50), (sx * 0.58, y, 0.62), 0.06, 12))   # saddle fitting
    skids = part(coll, 'skids', merge(*bms), M['stripe'])   # skid tubes in the matte black
    steps = []
    for y in (1.05, -0.95):
        for sx in (1, -1):
            steps.append(rbox((sx * 1.035, y, 0.335), (0.20, 0.44, 0.025), 0.006, 1))
            steps.append(rbox((sx * 1.035, y, 0.31), (0.03, 0.06, 0.05), 0.004, 1))
    return [skids, part(coll, 'steps', merge(*steps), M['tread'], 30, 0.4)]


def skin_point(y, z, side, ref, push=0.004):
    """Point on the fuselage skin at (y, z) on the given side (+1 right, -1 left), pushed outwards."""
    hit = ref.ray_cast(Vector((side * 2.0, y, z)), Vector((-side, 0, 0)))
    if hit[0] is None:
        return None
    return hit[0] + hit[1] * push


def build_details(coll, M, ref):
    out = []
    seams, handles = [], []
    for side in (1, -1):
        for y0, y1, z0, z1 in ((0.44, 1.30, 0.80, 2.16), (-1.06, 0.40, 0.80, 2.12)):
            outline = rounded_rect(y0, y1, z0, z1, 0.12, 4)
            dense = []          # resample: straight chords would cut under the curved skin
            for (ya, za), (yb, zb) in zip(outline, outline[1:] + outline[:1]):
                k = max(1, int(math.hypot(yb - ya, zb - za) / 0.04))
                dense += [(ya + (yb - ya) * i / k, za + (zb - za) * i / k) for i in range(k)]
            pts = [skin_point(y, z, side, ref) for y, z in dense]
            pts = [p for p in pts if p is not None]
            pts.append(pts[0])
            seams.append(tube(pts, 0.006, 5, caps=False))
            hp = skin_point(y0 + 0.12, 1.16, side, ref, 0.02)
            handles.append(rbox(hp, (0.02, 0.14, 0.025), 0.006, 1))
    out.append(part(coll, 'door_seams', merge(*seams), M['dark'], 60))
    out.append(part(coll, 'door_handles', merge(*handles), M['metal']))
    # searchlight on a yoke under the nose
    sl = []
    base = Vector((0.0, 1.78, 0.60))
    sl.append(cyl(base, base + Vector((0, 0, -0.12)), 0.05, 12))
    sl.append(cyl(base + Vector((-0.15, 0, -0.14)), base + Vector((0.15, 0, -0.14)), 0.025, 8))
    d = Vector((0, math.cos(math.radians(25)), -math.sin(math.radians(25))))
    c = base + Vector((0, 0.02, -0.20))
    sl.append(cyl(c - d * 0.16, c + d * 0.12, 0.12, 24))
    out.append(part(coll, 'searchlight_housing', merge(*sl), M['dark']))
    out.append(part(coll, 'searchlight_lens', cyl(c + d * 0.12, c + d * 0.125, 0.105, 24), M['lens']))
    lamp = bpy.data.objects.new('searchlight', None)
    lamp.empty_display_size = 0.2
    lamp.location = c + d * 0.13
    lamp.rotation_euler = d.to_track_quat('Y', 'Z').to_euler()
    coll.objects.link(lamp)
    out.append(lamp)
    # sensor turret (camera ball) under the nose, on a short mount
    ball = Vector((0.0, 2.30, 0.55))
    tur = [cyl(ball + Vector((0, 0, 0.04)), (0.0, 2.30, 0.76), 0.085, 16), ellipsoid(ball, (0.16, 0.16, 0.16), 24, 14)]
    out.append(part(coll, 'sensor_turret', merge(*tur), M['dark']))
    out.append(part(coll, 'sensor_window', cyl(ball + Vector((0, 0.145, 0.01)), ball + Vector((0, 0.163, 0.01)), 0.075, 20), M['visor']))
    # upper wire-strike cutter on the roof above the windshield
    p0, p1 = Vector((0, 1.22, 2.29)), Vector((0, 1.58, 2.66))
    ax = (p1 - p0)
    rot = ax.to_track_quat('Z', 'Y').to_matrix()
    blade = rbox((p0 + p1) / 2, (0.022, 0.07, ax.length), 0.006, 1, rot)
    out.append(part(coll, 'wire_cutter', merge(blade, rbox(p0, (0.08, 0.16, 0.05), 0.01, 1)), M['dark']))
    # rescue hoist above the right rear door
    hb = []
    hb.append(rbox((1.02, -0.30, 2.30), (0.62, 0.11, 0.11), 0.015, 2))
    hb.append(cyl((1.36, -0.48, 2.24), (1.36, -0.12, 2.24), 0.11, 20))
    hb.append(cyl((1.36, -0.30, 2.13), (1.36, -0.30, 1.92), 0.006, 6))
    hb.append(rbox((1.36, -0.30, 1.88), (0.05, 0.03, 0.08), 0.008, 1))
    out.append(part(coll, 'hoist', merge(*hb), None, 40, 0.5, lambda c: 1 if c.z < 2.0 else 0, [M['dark'], M['metal']]))
    # antennas and pitot tubes
    an = []
    an.append(tube([(0, -4.4, 2.10), (0, -4.62, 2.62)], 0.006, 6))
    an.append(rbox((0.25, -0.35, 0.52), (0.012, 0.22, 0.14), 0.004, 1, Matrix.Rotation(math.radians(-20), 3, 'X')))
    for sx in (1, -1):
        an.append(tube([(sx * 0.22, 1.58, 2.26), (sx * 0.22, 1.66, 2.36), (sx * 0.22, 1.92, 2.36)], 0.009, 6))
    out.append(part(coll, 'antennas', merge(*an), M['dark']))
    return out


# --------------------------------------------------------------------------
# 5. Cabin interior and pilot (shown only during the intro flight)
# --------------------------------------------------------------------------
FLOOR_Z = 0.70
SEAT_EYE = Vector((0.50, -0.80, 1.84))     # rear right passenger, looking forward


def section_poly(y, z0, z1, inset=0.03, n=14):
    """Closed (x, z) outline of the cabin at station y between z0 and z1, inset from the skin."""
    zs = np.linspace(z0, z1, n)
    right = [(max(0.05, section_halfwidth(y, z) - inset), z) for z in zs]
    return right + [(-x, z) for x, z in reversed(right)]


def seat(x, y, front):
    sz = FLOOR_Z + 0.40
    b = [rbox((x, y, sz), (0.46, 0.46, 0.10), 0.035, 3),
         rbox((x, y - 0.27, sz + 0.36), (0.46, 0.09, 0.66), 0.035, 3, Matrix.Rotation(math.radians(-10), 3, 'X'))]
    if front:
        b.append(rbox((x, y - 0.33, sz + 0.78), (0.26, 0.08, 0.18), 0.03, 2, Matrix.Rotation(math.radians(-10), 3, 'X')))
    frame = []
    for sx in (-0.18, 0.18):
        for sy in (-0.16, 0.16):
            frame.append(cyl((x + sx, y + sy, FLOOR_Z), (x + sx, y + sy, sz - 0.05), 0.016, 8))
    return b, frame


def build_interior(coll, M):
    out = []
    # floor slab and rear bulkhead follow the skin
    fl = bmesh.new()
    ys = np.linspace(-1.32, 2.02, 18)
    rows = []
    for y in ys:
        hw = section_halfwidth(y, FLOOR_Z) - 0.02
        rows.append([fl.verts.new((x, y, FLOOR_Z)) for x in np.linspace(-hw, hw, 6)])
    for a, b in zip(rows[:-1], rows[1:]):
        for k in range(5):
            fl.faces.new((a[k], a[k + 1], b[k + 1], b[k]))
    out.append(part(coll, 'floor', fl, M['floor'], 30, 1.0))
    bh = bmesh.new()
    y = -1.32
    poly = section_poly(y, FLOOR_Z - 0.02, 2.25, 0.02)
    bh.faces.new([bh.verts.new((x, y, z)) for x, z in poly])
    bmesh.ops.triangulate(bh, faces=bh.faces)
    out.append(part(coll, 'bulkhead', bh, M['liner']))
    # instrument panel, glare shield, screens, console, controls
    tilt = Matrix.Rotation(math.radians(-18), 3, 'X')
    dash = [rbox((0, 1.70, 1.30), (1.22, 0.10, 0.36), 0.02, 2, tilt),
            rbox((0, 1.63, 1.52), (1.30, 0.32, 0.05), 0.02, 2),
            rbox((0, 1.32, 0.98), (0.30, 0.62, 0.30), 0.03, 2, Matrix.Rotation(math.radians(12), 3, 'X'))]
    out.append(part(coll, 'panel', merge(*dash), M['panel']))
    scr = []
    for x in (-0.40, 0.0, 0.40):
        c = Vector((x, 1.70, 1.31)) + tilt @ Vector((0, -0.052, 0))
        scr.append(rbox(c, (0.28, 0.004, 0.20), 0.0, 1, tilt))
    out.append(part(coll, 'screens', merge(*scr), M['screen']))
    ctl = []
    for x in (-0.45, 0.45):
        ctl.append(tube(spline([(x, 1.10, FLOOR_Z), (x, 1.13, 1.0), (x, 1.12, 1.24)], 4), 0.016, 8))
        ctl.append(cyl((x, 1.12, 1.22), (x, 1.12, 1.33), 0.022, 10))
        ctl.append(cyl((x - 0.30, 0.80, 0.90), (x - 0.30, 1.12, 1.00), 0.018, 8))
        for px in (-0.12, 0.12):
            ctl.append(rbox((x + px, 1.78, FLOOR_Z + 0.10), (0.08, 0.03, 0.16), 0.008, 1,
                            Matrix.Rotation(math.radians(30), 3, 'X')))
    out.append(part(coll, 'controls', merge(*ctl), M['dark']))
    # seats: two crew seats, three rear passenger seats facing forward
    cush, frames = [], []
    for x, y, front in ((-0.45, 0.82, True), (0.45, 0.82, True), (-0.50, -0.78, False), (0.0, -0.78, False), (0.50, -0.78, False)):
        b, f = seat(x, y, front)
        cush += b
        frames += f
    out.append(part(coll, 'seats', merge(*cush), M['seat'], 40, 0.5))
    out.append(part(coll, 'seat_frames', merge(*frames), M['metal']))
    out += build_pilot(coll, M, -0.45, 0.82)
    return out


def build_pilot(coll, M, x, y):
    """Faceless pilot in a helmet with the visor down, hands on the cyclic and collective."""
    sz = FLOOR_Z + 0.45
    suit = []
    suit.append(ellipsoid((x, y - 0.12, sz + 0.36), (0.19, 0.13, 0.30), 20, 12, Matrix.Rotation(math.radians(-8), 3, 'X')))
    suit.append(ellipsoid((x, y - 0.04, sz + 0.06), (0.18, 0.16, 0.10), 16, 8))
    for sx in (-1, 1):
        hip, knee, ankle = (Vector((x + sx * 0.10, y - 0.02, sz + 0.06)), Vector((x + sx * 0.12, y + 0.40, sz + 0.12)),
                            Vector((x + sx * 0.12, y + 0.78, FLOOR_Z + 0.10)))
        suit.append(tube(spline([hip, knee, ankle], 4), 0.07, 12, r_fn=lambda t: 0.075 - 0.025 * t))
        sh = Vector((x + sx * 0.20, y - 0.12, sz + 0.58))
        el = Vector((x + sx * 0.26, y + 0.12, sz + 0.34))
        hand = Vector((x, 1.12, 1.27)) if sx > 0 else Vector((x - 0.30, 1.05, 0.99))
        suit.append(tube(spline([sh, el, hand + Vector((0, -0.07, 0))], 4), 0.05, 10, r_fn=lambda t: 0.055 - 0.015 * t))
    out = [part(coll, 'pilot_suit', merge(*suit), M['suit'], 50, 0.4)]
    dark = []
    for sx in (-1, 1):
        dark.append(rbox((x + sx * 0.12, y + 0.83, FLOOR_Z + 0.06), (0.10, 0.24, 0.10), 0.03, 2))
        hand = Vector((x, 1.12, 1.27)) if sx > 0 else Vector((x - 0.30, 1.05, 0.99))
        dark.append(ellipsoid(hand + Vector((0, -0.03, 0)), (0.045, 0.06, 0.04), 10, 6))
    dark.append(cyl((x, y - 0.10, sz + 0.62), (x, y - 0.08, sz + 0.74), 0.06, 12))
    out.append(part(coll, 'pilot_gear', merge(*dark), M['rubber']))
    head = Vector((x, y - 0.06, sz + 0.86))
    out.append(part(coll, 'pilot_helmet', ellipsoid(head, (0.135, 0.15, 0.14), 20, 12), M['helmet']))
    out.append(part(coll, 'pilot_visor', ellipsoid(head + Vector((0, 0.085, -0.025)), (0.115, 0.08, 0.07), 18, 10), M['visor']))
    return out


# --------------------------------------------------------------------------
# 6. Assembly and export
# --------------------------------------------------------------------------
def empty(coll, name, loc=(0, 0, 0), parent=None, size=0.3):
    e = bpy.data.objects.new(name, None)
    e.empty_display_size = size
    e.location = loc
    coll.objects.link(e)
    if parent is not None:
        e.parent = parent
    return e


def build_all():
    sc, coll = work_scene()
    clear_collection(coll)
    for m in list(bpy.data.meshes):
        if m.users == 0 and m.get(TAG):
            bpy.data.meshes.remove(m)
    M = materials()
    shell, glass = build_fuselage(coll, M)
    bm = bmesh.new()
    bm.from_mesh(shell.data)
    ref = BVHTree.FromBMesh(bm)
    bm.free()
    ext = build_tail(coll, M) + build_cowling(coll, M) + build_skids(coll, M)
    det = build_details(coll, M, ref)
    lamp = next(o for o in det if o.type == 'EMPTY')
    ext += [o for o in det if o.type == 'MESH']
    inner = build_interior(coll, M)
    mrotor = build_main_rotor(coll, M)
    trotor = build_tail_rotor(coll, M)

    root = empty(coll, 'heli', size=1.0)
    join(shell, ext)
    shell.name = shell.data.name = 'heli_body'
    shell.parent = root
    glass.name = glass.data.name = 'heli_glass'
    glass.parent = shell
    first = inner[0]
    join(first, inner[1:])
    first.name = first.data.name = 'heli_interior'
    first.parent = shell
    # spinning parts: an empty at the hub (the pivot the game spins) with the mesh as its child,
    # so mesh quantisation by gltfpack can never move the pivot
    for ob, name in ((mrotor, 'main_rotor'), (trotor, 'tail_rotor')):
        ob.name = ob.data.name = name + '_mesh'
        piv = empty(coll, name, ob.location.copy(), shell)
        ob.parent = piv
        ob.location = (0, 0, 0)
    lamp.parent = shell
    empty(coll, 'seat_eye', SEAT_EYE, shell, 0.15)
    sc.view_layers[0].update()
    return root


def triangle_count():
    _, coll = work_scene()
    out = {}
    for o in coll.objects:
        if o.type == 'MESH':
            o.data.calc_loop_triangles()
            out[o.name] = len(o.data.loop_triangles)
    return out


def export_glb(path=RAW_GLB, image_format='WEBP'):
    sc, coll = work_scene()
    vl = sc.view_layers[0]
    for o in sc.objects:
        o.select_set(False, view_layer=vl)
    for o in coll.objects:
        o.select_set(True, view_layer=vl)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with bpy.context.temp_override(scene=sc, view_layer=vl):
        bpy.ops.export_scene.gltf(
            filepath=path, export_format='GLB', use_selection=True, use_active_scene=True,
            export_apply=False, export_yup=True, export_texcoords=True, export_normals=True,
            export_tangents=False, export_materials='EXPORT', export_vertex_color='NONE',
            export_image_format=image_format, export_cameras=False, export_lights=False,
            export_animations=False, export_extras=False)
    return os.path.getsize(path)


if __name__ == '__main__':
    import sys
    if '--all' in sys.argv:
        build_all()
        print('triangles', sum(triangle_count().values()))
        print('GLB bytes', export_glb())
        # then: npx gltfpack -i assets-src/heli/export/heli_utility_raw.glb -o public/assets/models/heli_utility.glb -cc -kn -km
