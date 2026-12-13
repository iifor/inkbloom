"""Run with Blender 5 in background factory mode. Build editable copies of the four skins."""
from pathlib import Path
from mathutils import Vector
import bpy
import bmesh

ROOT = Path(__file__).resolve().parents[2] / "art/models/inkbloom"


def import_form(stem, spirit):
    prefix = 'Ink' if spirit else 'Human'
    file = ROOT / (stem + ('-Ink' if spirit else '') + '.glb')
    prior = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=str(file), merge_vertices=False, bone_heuristic='BLENDER')
    objects = set(bpy.data.objects) - prior
    model = next(o for o in objects if 'parts' in o)
    rig = next(o for o in objects if o.type == 'ARMATURE')
    group = bpy.data.collections.new('墨兽 · ' + stem if spirit else '人形 · ' + stem)
    bpy.context.scene.collection.children.link(group)
    anchor = bpy.data.objects.new(prefix + ' · Placement', None)
    anchor.location.x = 1.37 if spirit else -1.37
    anchor.rotation_euler.z = -.42 if spirit else .28
    group.objects.link(anchor)
    for obj in objects:
        if not obj.users_collection or obj.hide_render:
            continue
        for old in list(obj.users_collection):
            old.objects.unlink(obj)
        group.objects.link(obj)
        if not obj.parent:
            obj.parent = anchor
        if obj.type in ('ARMATURE', 'EMPTY'):
            obj.hide_set(True)
    source = model.data
    # Solid texture display takes the active image from the node graph.
    # Select the colour map explicitly, never the packed metal/roughness mask.
    assert source.color_attributes
    for suffix in ['-Gouache', '-Rain']:
        material = bpy.data.materials[file.stem + suffix]
        nodes = material.node_tree.nodes
        maps = [n for n in nodes if n.type == 'TEX_IMAGE' and n.image]
        assert len(maps) >= 3
        albedo = next(n for n in maps if 'Pigments' in n.image.name)
        for node in nodes:
            node.select = node == albedo
        nodes.active = albedo
    labels = list(model['parts'])
    total = 0
    for index, label in enumerate(labels):
        part = model.copy()
        part.data = source.copy()
        part.name = prefix + ' · ' + label
        part.data.name = part.name
        group.objects.link(part)
        bm = bmesh.new()
        bm.from_mesh(part.data)
        layer = bm.verts.layers.float['_INKPART']
        drop = [v for v in bm.verts if round(v[layer]) != index]
        bmesh.ops.delete(bm, geom=drop, context='VERTS')
        bm.to_mesh(part.data)
        bm.free()
        part.data.update()
        keys = part.data.shape_keys
        assert keys and len(keys.key_blocks) == 9, label
        assert all(len(k.data) == len(part.data.vertices) for k in keys.key_blocks)
        # Keep just the animated slots linked to the expression controls.
        if not any((v.co - b.co).length_squared > 1e-12
                   for key in list(keys.key_blocks)[1:]
                   for v, b in zip(key.data, keys.reference_key.data)):
            part.shape_key_clear()
        else:
            print('Expression slot', part.name)
        assert part.data.polygons and part.find_armature() == rig
        assert all(v.groups for v in part.data.vertices)
        total += len(part.data.polygons)
        part['slot'] = label
        for key in ['parts', 'palette', 'washes', 'atlas']:
            if key in part:
                del part[key]
    # A single set of sliders drives every split piece, including ornaments.
    control = bpy.data.objects[prefix + (' · Face' if spirit else ' · Features')].data.shape_keys
    for part in group.objects:
        if part.type != 'MESH' or part == model:
            continue
        keys = part.data.shape_keys
        if not keys or keys == control:
            continue
        for key in list(keys.key_blocks)[1:]:
            driver = key.driver_add('value').driver
            driver.type = 'SUM'
            var = driver.variables.new()
            var.type = 'SINGLE_PROP'
            target = var.targets[0]
            target.id_type = 'KEY'
            target.id = control
            target.data_path = control.key_blocks[key.name].path_from_id('value')
    assert total == len(source.polygons)
    bpy.data.objects.remove(model, do_unlink=True)
    bpy.data.meshes.remove(source)
    ad = rig.animation_data
    idle = next(t for t in ad.nla_tracks if t.name == 'Idle').strips[0]
    ad.action = idle.action
    ad.action_slot = idle.action_slot
    ad.use_nla = False
    for track in ad.nla_tracks:
        action = track.strips[0].action
        action.use_fake_user = True
        action.name = prefix + '_' + track.name
    print(stem, prefix, len(labels), 'parts', total, 'faces', len(ad.nla_tracks), 'clips')


if not bpy.app.background:
    raise RuntimeError('Use a fresh background Blender process')
for character in ['Yanzhou', 'Zhutang']:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.context.preferences.filepaths.save_version = 0
    bpy.context.scene.render.fps = 60
    import_form(character, False)
    import_form(character, True)
    scene = bpy.context.scene
    scene.frame_start = 1
    scene.frame_end = 216
    scene.frame_set(2)
    bpy.ops.object.select_all(action='DESELECT')
    for screen in bpy.data.screens:
        for area in screen.areas:
            if area.type == 'VIEW_3D':
                space = area.spaces.active
                space.overlay.show_overlays = False
                space.shading.type = 'SOLID'
                space.shading.color_type = 'TEXTURE'
                space.shading.show_cavity = True
                space.shading.cavity_type = 'WORLD'
                space.region_3d.view_distance = 7.55
                space.region_3d.view_location = (0, 0, 1.61)
                space.region_3d.view_rotation = Vector((0, 1, -.115)).to_track_quat('-Z', 'Y')
    bpy.ops.file.pack_all()
    bpy.ops.wm.save_as_mainfile(filepath=str(ROOT / (character + '.blend')), compress=True)
