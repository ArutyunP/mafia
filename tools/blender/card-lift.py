"""Render a role card reveal preview. Run with Blender in background mode."""
import bpy
import math
from pathlib import Path
from mathutils import Vector

root = Path(__file__).resolve().parents[2]
out = root / "design" / "blender-lift-preview"
out.mkdir(parents=True, exist_ok=True)
bpy.ops.object.select_all(action="SELECT")
bpy.ops.object.delete(use_global=False)
scene = bpy.context.scene
scene.render.engine = "BLENDER_EEVEE"
scene.render.resolution_x = 720
scene.render.resolution_y = 960
scene.view_settings.view_transform = "Standard"
scene.render.resolution_percentage = 100
scene.render.fps = 24
scene.frame_start = 1
scene.frame_end = 72
scene.world.color = (0.16, 0.16, 0.16)

def material(name, color, metallic=0):
    m = bpy.data.materials.new(name)
    m.diffuse_color = (*color, 1)
    m.use_nodes = True
    m.node_tree.nodes.clear()
    p = m.node_tree.nodes.new("ShaderNodeBsdfPrincipled")
    output = m.node_tree.nodes.new("ShaderNodeOutputMaterial")
    m.node_tree.links.new(p.outputs["BSDF"], output.inputs["Surface"])
    p.inputs["Base Color"].default_value = (*color, 1)
    p.inputs["Metallic"].default_value = metallic
    return m

gold = material("Brass", (0.42, 0.23, 0.08), 0.65)
dark = material("Card back", (0.035, 0.055, 0.065))
floor = material("Table", (0.025, 0.035, 0.045))
rig = bpy.data.objects.new("Card motion", None)
bpy.context.collection.objects.link(rig)

def box(name, size, loc, mat, parent=None, bevel=0):
    bpy.ops.mesh.primitive_cube_add(size=1, location=loc)
    obj = bpy.context.object
    obj.name = name
    obj.scale = size
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    obj.data.materials.append(mat)
    if bevel:
        mod = obj.modifiers.new("Rounded edges", "BEVEL")
        mod.width = bevel
        mod.segments = 4
        obj.modifiers.new("Normals", "WEIGHTED_NORMAL")
    obj.parent = parent
    return obj

box("Card edge", (2.4, 3.2, 0.07), (0, 0, 0), gold, rig, 0.06)
box("Back inset", (2.25, 3.05, 0.012), (0, 0, -0.04), dark, rig, 0.005)
for angle in (0, math.pi / 4):
    bpy.ops.mesh.primitive_torus_add(major_radius=0.49, minor_radius=0.014,
                                    location=(0, 0, -0.055))
    obj = bpy.context.object
    obj.parent = rig
    obj.rotation_euler.z = angle
    obj.data.materials.append(gold)

front = material("Printed card", (1, 1, 1))
nodes = front.node_tree.nodes
tex = nodes.new("ShaderNodeTexImage")
tex.image = bpy.data.images.load(str(root / "apps/web/public/role-cards/karti/sheriff-1.jpg"))
shader = next(node for node in nodes if node.type == "BSDF_PRINCIPLED")
front.node_tree.links.new(tex.outputs["Color"], shader.inputs["Emission Color"])
shader.inputs["Emission Strength"].default_value = 1.0
shader.inputs["Base Color"].default_value = (0, 0, 0, 1)
shader.inputs["Specular IOR Level"].default_value = 0
bpy.ops.mesh.primitive_plane_add(size=2, location=(0, 0, 0.037))
face = bpy.context.object
face.name = "Sheriff face"
face.scale = (1.17, 1.57, 1)
face.parent = rig
face.data.materials.append(front)

# Keep the card parallel to the camera throughout the reveal.
camera_tilt = math.atan2(0.7, 7.8 - 0.15)
cover = box("Cover", (2.34, 3.14, 0.012), (0, 0, 0.05), dark, rig, 0.005)
bpy.ops.mesh.primitive_torus_add(major_radius=0.49, minor_radius=0.018,
                                location=(0, 0, 0.065))
emblem = bpy.context.object
emblem.parent = rig
emblem.data.materials.append(gold)
for frame, height, scale in ((1, 0.12, 0.94), (12, 0.12, 0.94),
                             (34, 1.0, 1.04), (52, 0.2, 1.0), (72, 0.2, 1.0)):
    rig.rotation_euler.x = camera_tilt
    rig.location.z = height
    rig.scale = (scale, scale, scale)
    rig.keyframe_insert(data_path="scale", frame=frame)
    rig.keyframe_insert(data_path="location", frame=frame)
for obj, initially_hidden in ((face, True), (cover, False), (emblem, False)):
    for frame, hidden in ((1, initially_hidden), (31, initially_hidden),
                          (32, not initially_hidden), (72, not initially_hidden)):
        obj.hide_render = hidden
        obj.keyframe_insert(data_path="hide_render", frame=frame)
box("Table", (200, 200, 0.1), (0, 0, -0.08), floor)

def aim(obj, point):
    obj.rotation_euler = (Vector(point) - obj.location).to_track_quat("-Z", "Y").to_euler()

bpy.ops.object.camera_add(location=(0, -0.7, 7.8))
camera = bpy.context.object
aim(camera, (0, 0, 0.15))
camera.data.type = "ORTHO"
camera.data.ortho_scale = 4.65
scene.camera = camera
for loc, energy, size, color in (((-3, 2, 6), 500, 4, (1, 0.78, 0.52)),
                                  ((3, -2, 5), 350, 3, (0.6, 0.78, 1))):
    bpy.ops.object.light_add(type="AREA", location=loc)
    light = bpy.context.object
    light.data.energy = energy
    light.data.shape = "DISK"
    light.data.size = size
    light.data.color = color
    aim(light, (0, 0, 0))

bpy.ops.file.pack_all()
scene.frame_set(1)
bpy.context.preferences.filepaths.save_version = 0
bpy.ops.wm.save_as_mainfile(filepath=str(out / "card-lift.blend"))
scene.render.image_settings.file_format = "PNG"
scene.render.filepath = str(out / "frames" / "frame-")
bpy.ops.render.render(animation=True)
