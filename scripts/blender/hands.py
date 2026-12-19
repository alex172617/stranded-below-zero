"""
STRANDED: BELOW ZERO -- first-person hands, built in Blender from code.

One right hand and wrist on a 17-bone rig (forearm, hand, three bones for each
finger, three for the thumb), with three skinned meshes sharing it:

    hand_glove   insulated five-finger glove with a gauntlet cuff
    hand_mitten  insulated mitten: separate thumb, the four fingers in one shell
    hand_bare    bare hand (simplified: no nails modelled as geometry, no creases)

The left hand is the same model mirrored in the game. No external textures,
scans or models: the fabric, the reinforced palm and the stitching are drawn by
the game's shader from region masks stored in the vertex colours:

    R  reinforced palm patch (1 inside, 0 outside, soft edge)
    G  cuff (knit/elastic band at the wrist)
    B  nail area (bare hand only)

Method (same as scripts/blender/animals.py): a smooth union of anatomically
placed primitives, sampled into a signed distance field, meshed with surface
nets, decimated, shaded smooth, weighted from the same primitives.

Axes (Blender, Z up): fingers point along +Y (forward in the game, which looks
down -Z), the palm faces -Z (down), the thumb is on the -X side (right hand).
Every finger bone's local Z axis points to the back of the hand, so flexing a
joint toward the palm is a negative rotation about the bone's local X axis.

    blender --background --factory-startup --python scripts/blender/hands.py
"""
import bpy, bmesh, math, os, sys, json, time
import numpy as np
from mathutils import Vector

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import animals as A  # noqa: E402  (shared SDF, meshing, weights and export helpers)

ROOT = A.ROOT
SRC = ROOT + 'assets-src/hands/'
OUT = ROOT + 'public/assets/models/hands.glb'
H = 0.0016  # field resolution (m)

# Finger layout (right hand, palm down): (name, MCP x, MCP y, lengths, base radius, tip radius, splay deg)
FINGERS = [
    ('index', -0.0285, 0.094, (0.043, 0.026, 0.022), 0.0088, 0.0070, -4),
    ('middle', -0.0090, 0.098, (0.047, 0.029, 0.023), 0.0090, 0.0072, 0),
    ('ring', 0.0110, 0.094, (0.044, 0.027, 0.022), 0.0085, 0.0068, 4),
    ('pinky', 0.0295, 0.085, (0.035, 0.021, 0.019), 0.0075, 0.0062, 9),
]
# Thumb: CMC joint, then metacarpal / proximal / distal directions and lengths
THUMB_CMC = Vector((-0.022, 0.012, -0.010))
THUMB = [(Vector((-0.62, 0.70, -0.36)), 0.044, 0.0135), (Vector((-0.42, 0.86, -0.30)), 0.032, 0.0112), (Vector((-0.30, 0.93, -0.22)), 0.027, 0.0098)]
THUMB_NAIL = Vector((-0.55, -0.05, 0.83))  # back (nail side) of the thumb


def rot_z(v, deg):
    a = math.radians(deg)
    return Vector((v.x * math.cos(a) - v.y * math.sin(a), v.x * math.sin(a) + v.y * math.cos(a), v.z))


def joints():
    """Joint positions per digit: list of 4 points (base .. tip)."""
    out = {}
    for name, x, y, L, r0, r1, splay in FINGERS:
        d = rot_z(Vector((0, 1, 0)), -splay)
        p = [Vector((x, y, 0.0))]
        for l in L:
            p.append(p[-1] + d * l)
        out[name] = p
    p = [THUMB_CMC.copy()]
    for d, l, _r in THUMB:
        p.append(p[-1] + d.normalized() * l)
    out['thumb'] = p
    return out


def skeleton():
    S = A.Skel()
    S.add('forearm', (0, -0.24, 0), (0, 0, 0))
    S.add('hand', (0, 0, 0), (0, 0.09, 0), 'forearm', connect=True)
    J = joints()
    for name in ('index', 'middle', 'ring', 'pinky', 'thumb'):
        p = J[name]
        S.add(name + '1', p[0], p[1], 'hand')
        S.add(name + '2', p[1], p[2], name + '1', connect=True)
        S.add(name + '3', p[2], p[3], name + '2', connect=True)
    return S, J


def build_armature(coll, S):
    data = bpy.data.armatures.new('hand_rig')
    ob = bpy.data.objects.new('hand_r', data)
    coll.objects.link(ob)
    vl = bpy.context.view_layer
    vl.objects.active = ob
    ob.select_set(True)
    bpy.ops.object.mode_set(mode='EDIT')
    ebs = {}
    for (n, h, t, par, con, dfm) in S.bones:
        eb = data.edit_bones.new(n)
        eb.head, eb.tail = h, t
        eb.use_deform = dfm
        if par:
            eb.parent = ebs[par]
            eb.use_connect = con
        # Local Z toward the back of the hand (the nail side for the thumb).
        eb.align_roll(THUMB_NAIL if n.startswith('thumb') else Vector((0, 0, 1)))
        ebs[n] = eb
    bpy.ops.object.mode_set(mode='OBJECT')
    for pb in ob.pose.bones:
        pb.rotation_mode = 'QUATERNION'
    return ob


def prims_for(kind, J):
    """Primitives for one mesh. kind: glove | mitten | bare."""
    g = {'glove': 0.0026, 'mitten': 0.0045, 'bare': 0.0}[kind]
    P = []
    # Forearm stub and wrist (hidden under the sleeve beyond the cuff)
    P.append(A.cone('forearm', (0, -0.12, 0.0), (0, -0.01, 0.0), 0.027 + g, 0.023 + g, k=0.01, sx=1.32))
    # Palm: a flattened body, thicker at the heel, plus the thenar and hypothenar pads
    P.append(A.ell('hand', (0.001, 0.048, -0.001), (0.041 + g, 0.052 + g, 0.0135 + g), k=0.012))
    P.append(A.ell('hand', (0.0, 0.012, -0.002), (0.031 + g, 0.022 + g, 0.016 + g), k=0.012))
    P.append(A.ell(['hand', 'thumb1'], (-0.021, 0.03, -0.008), (0.016 + g, 0.026 + g, 0.012 + g), rot=(0, 0, 25), k=0.01))
    P.append(A.ell('hand', (0.026, 0.035, -0.006), (0.012 + g, 0.03 + g, 0.01 + g), k=0.01))
    # Knuckle row
    for name, x, y, L, r0, r1, splay in FINGERS:
        P.append(A.ell('hand', (x, y - 0.006, 0.001), (0.0105 + g, 0.01 + g, 0.0105 + g), k=0.006))
    # Thumb
    t = J['thumb']
    rads = [THUMB[0][2], THUMB[1][2], THUMB[2][2], THUMB[2][2] * 0.86]
    for i in range(3):
        P.append(A.cone('thumb%d' % (i + 1), tuple(t[i]), tuple(t[i + 1]), rads[i] + g, rads[i + 1] + g, k=0.006))
    if kind == 'mitten':
        # One insulated shell around the four fingers, bending with the middle finger's bones
        m = J['middle']
        # Shell centred over the four fingers (they sit together inside a mitten)
        dx = 0.009
        widths = (0.074, 0.071, 0.062)
        for i in range(3):
            a, b = m[i], m[i + 1]
            ra = (0.0115 if i == 0 else 0.0108) + g
            rb = (0.0108 if i < 2 else 0.0095) + g
            P.append(A.cone('middle%d' % (i + 1), (a.x + dx, a.y, a.z), (b.x + dx, b.y, b.z), ra, rb, k=0.008, sx=widths[i] / (2 * ra)))
        P.append(A.ell('middle3', (m[3].x + dx, m[3].y - 0.006, m[3].z), (0.029 + g, 0.014 + g, 0.0105 + g), k=0.01))
    else:
        for name, x, y, L, r0, r1, splay in FINGERS:
            p = J[name]
            rr = [r0, r0 * 0.93 + r1 * 0.07, r0 * 0.4 + r1 * 0.6, r1]
            for i in range(3):
                P.append(A.cone(name + str(i + 1), tuple(p[i]), tuple(p[i + 1]), rr[i] + g, rr[i + 1] + g, k=0.004))
            # knuckle pads on the joints (slight bulge)
            if kind == 'bare':  # knuckles show through skin, not through insulation
                for i in (1, 2):
                    P.append(A.ell(name + str(i), tuple(p[i]), (rr[i] * 1.04, rr[i] * 0.8, rr[i] * 0.97), k=0.004))
    if kind != 'bare':
        # Gauntlet cuff: flared over the sleeve, with a rolled edge
        P.append(A.cone('forearm', (0, -0.085, 0.0), (0, -0.004, 0.0), 0.038, 0.031, k=0.01, sx=1.3))
        P.append(A.cone('forearm', (0, -0.088, 0.0), (0, -0.078, 0.0), 0.041, 0.040, k=0.004, sx=1.3))
    return P


def build_field(prims, h):
    pad = 4 * h + 0.01
    lo = np.min([p.lo - p.k for p in prims], 0) - pad
    hi = np.max([p.hi + p.k for p in prims], 0) + pad
    axes = [(lo[i] + np.arange(int(math.ceil((hi[i] - lo[i]) / h)) + 1) * h).astype(np.float32) for i in range(3)]
    F = np.full(tuple(len(a) for a in axes), 1.0, np.float32)
    for p in prims:
        m = p.k + 3 * h + 0.005
        sl = []
        for ax, arr in enumerate(axes):
            i0 = max(int(np.searchsorted(arr, p.lo[ax] - m)) - 1, 0)
            i1 = min(int(np.searchsorted(arr, p.hi[ax] + m)) + 1, len(arr))
            sl.append(slice(i0, i1))
        X, Y, Z = np.meshgrid(axes[0][sl[0]], axes[1][sl[1]], axes[2][sl[2]], indexing='ij')
        d = p.sdf(np.stack((X, Y, Z), -1))
        F[tuple(sl)] = A.smin(F[tuple(sl)], d, p.k)
    # Open the forearm end (the sleeve covers it)
    Y = axes[1][None, :, None]
    F = np.maximum(F, -(Y + 0.115))
    return F, np.array((axes[0][0], axes[1][0], axes[2][0]), np.float64)


def region_colours(kind, P, N, J):
    """Vertex colours: R palm patch, G cuff, B nails."""
    C = np.zeros((len(P), 3))
    y = P[:, 1]
    palm_side = np.clip((-N[:, 2] - 0.15) / 0.4, 0, 1)
    if kind != 'bare':
        # Reinforced palm: the palm and the inside of the thumb and fingers' first segments
        in_palm = np.clip((y + 0.004) / 0.01, 0, 1) * np.clip((0.118 - y) / 0.01, 0, 1)
        thumb_in = np.zeros(len(P))
        t = J['thumb']
        d = A.seg_dist(P, t[0], t[2])
        thumb_in = np.clip((0.022 - d) / 0.006, 0, 1)
        C[:, 0] = np.clip(np.maximum(in_palm, thumb_in) * palm_side, 0, 1)
        # Cuff band
        C[:, 1] = np.clip((-0.03 - y) / 0.012, 0, 1)
    else:
        back = np.clip((N[:, 2] - 0.3) / 0.4, 0, 1)
        for name in ('index', 'middle', 'ring', 'pinky', 'thumb'):
            p = J[name]
            tip, dist = p[3], p[2]
            seg = (tip - dist).normalized()
            q = P - np.array(tip[:])
            along = q @ np.array(seg[:])
            near = np.linalg.norm(q - along[:, None] * np.array(seg[:]), axis=1)
            nb = THUMB_NAIL if name == 'thumb' else Vector((0, 0, 1))
            nailside = np.clip(((N @ np.array(nb.normalized()[:])) - 0.35) / 0.3, 0, 1)
            C[:, 2] = np.maximum(C[:, 2], nailside * np.clip((along + 0.013) / 0.003, 0, 1) * np.clip((0.002 - along) / 0.003, 0, 1) * np.clip((0.011 - near) / 0.003, 0, 1))
        C[:, 2] = C[:, 2] * back if False else C[:, 2]
    return C


def build_mesh(kind, coll, S, J, tris):
    t0 = time.time()
    prims = prims_for(kind, J)
    F, origin = build_field(prims, H)
    verts, quads = A.surface_nets(F, origin, H)
    ob = A.mesh_from_numpy('hand_' + kind, verts, quads, coll)
    for attempt in range(4):
        n = A.tri_count(ob.data)
        if n <= tris:
            break
        md = ob.modifiers.new('dec', 'DECIMATE')
        md.decimate_type = 'COLLAPSE'
        md.ratio = tris / n * (0.995 if attempt == 0 else 0.97)
        md.use_collapse_triangulate = True
        A.apply_modifiers(ob)
    me = ob.data
    me.polygons.foreach_set('use_smooth', [True] * len(me.polygons))
    me.update()
    P = np.array([v.co[:] for v in me.vertices])
    N = np.array([v.normal[:] for v in me.vertices])
    edges = np.array([e.vertices[:] for e in me.edges], np.int64)
    names, W = A.compute_weights(P, prims, S, 0.004, 0.006, edges, smooth_iter=2)
    for j, n in enumerate(names):
        vg = ob.vertex_groups.new(name=n)
        for i in np.nonzero(W[:, j] > 0)[0]:
            vg.add([int(i)], float(W[i, j]), 'REPLACE')
    C = region_colours(kind, P, N, J)
    ca = me.color_attributes.new('Color', 'FLOAT_COLOR', 'POINT')
    ca.data.foreach_set('color', np.concatenate([C, np.ones((len(C), 1))], 1).astype(np.float32).ravel())
    me.color_attributes.active_color = ca
    me.color_attributes.render_color_index = 0
    me.materials.append(A.make_material('hand_' + kind, 0.8))
    print(f'[{kind}] {A.tri_count(me)} tris, {len(me.vertices)} verts, {time.time() - t0:.1f}s')
    return ob


def preview(arm, meshes):
    """Quick renders of each mesh in a test grip (fingers curled) for inspection."""
    sc = bpy.context.scene
    try:
        sc.render.engine = 'BLENDER_EEVEE_NEXT'
    except TypeError:
        try:
            sc.render.engine = 'BLENDER_EEVEE'
        except TypeError:
            pass
    sc.render.resolution_x, sc.render.resolution_y = 640, 480
    world = sc.world or bpy.data.worlds.new('w')
    sc.world = world
    world.use_nodes = True
    bg = next(n for n in world.node_tree.nodes if n.type == 'BACKGROUND')
    bg.inputs[0].default_value = (0.55, 0.6, 0.68, 1)
    bg.inputs[1].default_value = 1.0
    cam_d = bpy.data.cameras.new('cam')
    cam = bpy.data.objects.new('cam', cam_d)
    sc.collection.objects.link(cam)
    sc.camera = cam
    sun_d = bpy.data.lights.new('sun', 'SUN')
    sun_d.energy = 3
    sun = bpy.data.objects.new('sun', sun_d)
    sun.rotation_euler = (0.7, 0.2, 0.5)
    sc.collection.objects.link(sun)
    os.makedirs(SRC + 'preview/', exist_ok=True)
    shots = {'ortho': ((0.0, 0.07, 0.5), (0, 0.07, 0)), 'top': ((0.05, -0.12, 0.25), (0, 0.06, 0)), 'side': ((-0.28, 0.05, 0.02), (0, 0.06, 0)), 'palm': ((0.05, -0.05, -0.25), (0, 0.06, 0))}
    for curl in (0.0, 1.0):
        for pb in arm.pose.bones:
            pb.rotation_quaternion = (1, 0, 0, 0)
            n = pb.name
            if n[:-1] in ('index', 'middle', 'ring', 'pinky'):
                a = [-1.25, -1.45, -0.9][int(n[-1]) - 1] * curl
                pb.rotation_quaternion = (math.cos(a / 2), math.sin(a / 2), 0, 0)
            if n.startswith('thumb'):
                a = [-0.35, -0.6, -0.7][int(n[-1]) - 1] * curl
                pb.rotation_quaternion = (math.cos(a / 2), math.sin(a / 2), 0, 0)
        bpy.context.view_layer.update()
        for m in meshes:
            for o in meshes:
                o.hide_render = o is not m
            for sname, (loc, tgt) in shots.items():
                cam.location = loc
                d = Vector(tgt) - Vector(loc)
                cam.rotation_euler = d.to_track_quat('-Z', 'Y').to_euler()
                cam_d.type = 'ORTHO' if sname == 'ortho' else 'PERSP'
                cam_d.ortho_scale = 0.34
                cam_d.lens = 50
                sc.render.filepath = SRC + 'preview/%s_%s_%s.png' % (m.name, 'grip' if curl else 'open', sname)
                bpy.ops.render.render(write_still=True)
    for pb in arm.pose.bones:
        pb.rotation_quaternion = (1, 0, 0, 0)
    for o in meshes:
        o.hide_render = False


def export(arm, meshes):
    vl = bpy.context.view_layer
    for o in vl.objects:
        o.select_set(False)
    arm.select_set(True)
    for m in meshes:
        m.select_set(True)
    vl.objects.active = arm
    os.makedirs(SRC, exist_ok=True)
    raw = SRC + 'hands_raw.glb'
    bpy.ops.export_scene.gltf(
        filepath=raw, export_format='GLB', use_selection=True, export_yup=True,
        export_texcoords=False, export_normals=True, export_tangents=False,
        export_materials='EXPORT', export_vertex_color='MATERIAL', export_all_vertex_colors=False,
        export_cameras=False, export_lights=False, export_extras=False,
        export_skins=True, export_influence_nb=4, export_all_influences=False, export_def_bones=False,
        export_animations=False, export_morph=False, export_rest_position_armature=True, export_reset_pose_bones=True)
    return raw


if __name__ == '__main__':
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    bpy.ops.wm.read_factory_settings(use_empty=True)
    coll = A.collection('Hands')
    S, J = skeleton()
    arm = build_armature(coll, S)
    meshes = []
    for kind, tris in (('glove', 7000), ('mitten', 4500), ('bare', 7000)):
        m = build_mesh(kind, coll, S, J, tris)
        m.parent = arm
        md = m.modifiers.new('rig', 'ARMATURE')
        md.object = arm
        meshes.append(m)
    if '--nopreview' not in argv:
        preview(arm, meshes)
    raw = export(arm, meshes)
    # Float positions (-vpf): the game's shader reads rest-pose positions in metres
    # for the fabric pattern, the cuff and the snow, so they must not be quantized.
    import subprocess
    r = subprocess.run([A.GLTFPACK, '-i', raw, '-o', OUT, '-cc', '-kn', '-km', '-vpf'], capture_output=True, text=True)
    print(r.stdout.strip(), r.stderr.strip())
    if r.returncode != 0:
        raise RuntimeError('gltfpack failed')
    size = os.path.getsize(OUT)
    info = {'bytes': size, 'tris': {m.name: A.tri_count(m.data) for m in meshes}, 'bones': [b[0] for b in S.bones]}
    print('HANDS', json.dumps(info))
