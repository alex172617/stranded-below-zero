# Assets and Licences

## Third-party assets

Every third-party asset comes from **[Poly Haven](https://polyhaven.com)** and is released under **CC0 1.0 (public domain dedication)**: https://polyhaven.com/license. Credit is not required, but it is given below. Creator names were read from Poly Haven's public API (`api.polyhaven.com/info/<id>`) on 2026-12-17. Below Zero uses the same files as the original STRANDED (see ORIGINS.md), minus the fern and pine-roots models, the Japanese cedar bark texture and the Blender-built pine. The Pacific Northwest forest is replaced by procedural Alaskan boreal trees.

The files are downloaded by `scripts/fetch-assets.mjs`, which checks each one against the MD5 that Poly Haven publishes. No other asset source, paid asset or AI-generated asset is used.

### Textures (1k JPEG: diffuse, OpenGL normal, AO/roughness/metal)

| Asset | Creator(s) | Used for | Changes |
|---|---|---|---|
| [Forest Leaves 04](https://polyhaven.com/a/forest_leaves_04) | Rob Tuytel | Terrain: forest litter layer | Packed into a terrain texture array; tinted and blended in the shader |
| [Mud Forest](https://polyhaven.com/a/mud_forest) | eye-candy.xyz | Terrain: mud and trail layer | Packed into the array; under packed snow on trails in the shader |
| [Rock Face 03](https://polyhaven.com/a/rock_face_03) | Dario Barresi, Rico Cilliers | Terrain: rock layer | Packed into the array; darkened and moss-tinted |
| [River Small Rocks](https://polyhaven.com/a/river_small_rocks) | Rob Tuytel, Rico Cilliers | Terrain: gravel bars and riverbed | Packed into the array |
| [Forest Ground 04](https://polyhaven.com/a/forest_ground_04) | Rob Tuytel, Rico Cilliers | Terrain: dirt layer | Packed into the array |
| [Mossy Rock](https://polyhaven.com/a/mossy_rock) | Rob Tuytel | Terrain: moss layer | Packed into the array; green tint |
| [Bark Brown 02](https://polyhaven.com/a/bark_brown_02) | Rob Tuytel | White spruce, black spruce and dead-spruce bark; logs; posts | Tinted per species (dead spruce is silvered gray); snow settles on upward-facing bark in the shader |
| [Japanese Cedar Bark](https://polyhaven.com/a/japanese_cedar_bark) | Charlotte Baglioni | **Used only in the original STRANDED** (western red cedar bark). Not fetched or loaded in Below Zero (there are no cedars in this part of Alaska) | Tinted |
| [Weathered Planks](https://polyhaven.com/a/weathered_planks) | Dario Barresi, Dimitrios Savva | Cabin, shed and bridge planks | UVs scaled to world size |
| [Wood Planks Grey](https://polyhaven.com/a/wood_planks_grey) | Rob Tuytel | Decks and floors | UVs scaled to world size |
| [Rusty Metal Sheet](https://polyhaven.com/a/rusty_metal_sheet) | Amal Kumar | Roofs, tower hut | UVs scaled to world size |
| [Green Metal Rust](https://polyhaven.com/a/green_metal_rust) | Rob Tuytel | Tower equipment and panels | UVs scaled to world size |

### Models (glTF 1k, converted to GLB)

Each model was simplified and recompressed with [gltfpack](https://github.com/zeux/meshoptimizer) (MIT), using `-si <ratio> -cc -kn -km`. The textures embedded in the models are unchanged.

| Asset | Creator(s) | Used for | Simplification ratio |
|---|---|---|---|
| [Fern 02](https://polyhaven.com/a/fern_02) | Rob Tuytel, Rico Cilliers | **Used only in the original STRANDED.** Not fetched or loaded in Below Zero (ferns lie under the snow) | 0.12 |
| [Rock Moss Set 01](https://polyhaven.com/a/rock_moss_set_01) | Kless Gyzen | Mossy rocks | 0.12 |
| [Rock Moss Set 02](https://polyhaven.com/a/rock_moss_set_02) | Kless Gyzen | Mossy rocks | 0.12 |
| [Rock 07](https://polyhaven.com/a/rock_07) | Jenelle van Heerden | Boulders | 0.15 |
| [Tree Stump 01](https://polyhaven.com/a/tree_stump_01) | Rob Tuytel | Stumps | 0.1 |
| [Dead Tree Trunk](https://polyhaven.com/a/dead_tree_trunk) | Rob Tuytel | Fallen trunks | 0.06 |
| [Dry Branches Medium 01](https://polyhaven.com/a/dry_branches_medium_01) | Rico Cilliers | Fallen branches | 0.2 |
| [Pine Roots](https://polyhaven.com/a/pine_roots) | Rob Tuytel | **Used only in the original STRANDED.** Not fetched or loaded in Below Zero (roots lie under the snow) | 0.04 |
| [Vintage Radio Transceiver](https://polyhaven.com/a/vintage_radio_transceiver) | Mateusz Sadek | Cabin radio, tower radio | 0.25 |
| [Wooden Crate 02](https://polyhaven.com/a/wooden_crate_02) | James Ray Cock, Jurita Burger | Supply crates | 1 (recompressed only) |
| [Vintage Flashlight](https://polyhaven.com/a/vintage_flashlight) | Omar M. El-Safy | Flashlight pickup | 0.4 |
| [Wooden Table 01](https://polyhaven.com/a/WoodenTable_01) | Ethan Place | Cabin and camp tables (the cabin copy is stretched vertically to desk height at runtime) | 1 (recompressed only) |
| [Barrel Stove](https://polyhaven.com/a/barrel_stove) | MP | Cabin wood stove | 0.5 |
| [Portable Generator](https://polyhaven.com/a/portable_generator) | James Ray Cock | Tower generator | 0.35 |

### Sources for models built in Blender

These are inputs to models built for this project (next section). They are not loaded by the game directly. `npm run assets:fetch -- --blender-sources` downloads the helicopter's into `assets-src/heli/` and checks each against Poly Haven's MD5. The two pine sources were used only by the original STRANDED's pine model.

| Asset | Creator(s) | Used for | Changes |
|---|---|---|---|
| [Pine Bark](https://polyhaven.com/a/pine_bark) | Dimitrios Savva | **Original STRANDED only.** Bark of the PNW pine model (2k diffuse, OpenGL normal and AO/roughness/metal) | Downscaled to 1k and embedded in the GLB as WebP. A warm vertex-colour tint, bark-ridge geometry and a charred fire scar are added on top |
| [Pine Tree 01](https://polyhaven.com/a/pine_tree_01) | Rob Tuytel, Rico Cilliers | **Original STRANDED only.** Twig texture only (2k diffuse, alpha, OpenGL normal, AO/roughness/metal). The original tree model is **not** used | Cut into sprig cards, assembled into a new needle tuft and rendered into a new 2-cell foliage atlas (albedo+alpha and normal) |
| [Blue Metal Plate](https://polyhaven.com/a/blue_metal_plate) | Rob Tuytel | Helicopter paint: normal and AO/roughness/metal maps only (1k). The blue diffuse is **not** used | Normal map only under our own matte black paint (the ARM map is used for the dark metal parts); embedded as WebP |
| [Rubber Tiles](https://polyhaven.com/a/rubber_tiles) | Amal Kumar | Helicopter cabin floor (1k diffuse, normal, AO/roughness/metal) | Embedded as WebP |
| [Denim Fabric 04](https://polyhaven.com/a/denim_fabric_04) | colormass, Rico Cilliers | Helicopter seat fabric and the pilot's flight suit: normal and AO/roughness/metal maps (1k). The blue diffuse is **not** used | Downscaled to 512 px, under our own olive colours, embedded as WebP |
| [Metal Plate](https://polyhaven.com/a/metal_plate) | Rob Tuytel | Helicopter step treads (1k maps) | Downscaled to 512 px, embedded as WebP |

## Assets made for this project

These were all written as code in this repository. No generative-AI images or models are involved. The only external inputs are the CC0 source textures listed above for the helicopter model.

- **Trees and shrubs.** The boreal forest (white spruce, black spruce, paper birch, dead spruce) and the willow thickets are procedural meshes (`src/world/TreeGenerator.ts`, `src/world/GroundCover.ts`). Their needle-branch, bare-twig and birch-bark textures are painted on a canvas at runtime (`src/rendering/ProceduralTextures.ts`).
- **PNW pine model.** Used only in the original STRANDED; not part of Below Zero.
- **Helicopter model** (`public/assets/models/heli_utility.glb`, 0.45 MB). This is the helicopter in the game: the intro flight, the landing zone and the rescue. It is a generic light utility helicopter in a matte black military-style scheme, unarmed, with a nose sensor turret and a roof wire cutter, generated in Blender 5.3 by `scripts/blender/heli.py` with the four CC0 textures above. The design is our own: it does not reproduce a manufacturer's airframe and carries no insignia, serials, unit markings, logos or registration. About 42,100 triangles in one LOD, including the cabin interior and a faceless helmeted pilot. Compressed with gltfpack (`-cc -kn -km -vtf`, meshopt). If the file fails to load, the game falls back to a simple helicopter built from primitives in code.
- **Animal models** (`public/assets/models/moose.glb` 90 KB / 6,952 triangles, `caribou.glb` 86 KB / 5,974, `hare.glb` 34 KB / 1,474, gait data in `animals.json`). A cow moose (no antlers), a caribou cow (with antlers) and a snowshoe hare in white winter coat. Generated in headless Blender by `scripts/blender/animals.py`: each body is a smooth union of primitives sampled into a distance field and meshed (surface nets), decimated and shaded smooth; skin weights come from the same primitives; coat colour is a vertex colour. Walk and run cycles are solved with leg IK so the feet match the game's movement speed; idle and graze loops (a bounding hop for the hare). Compressed with gltfpack. No external textures, scans or generated images.
- **Grizzly** (`public/assets/models/grizzly.glb`, 91 KB / 6,980 triangles, gait data in `animals.json`). An adult grizzly with a shoulder hump, dished face, short round ears and long pale front claws, built by the same script (`grizzly_spec` in `scripts/blender/animals.py`) in the same way: idle, walk, gallop and graze (digging with a forepaw) loops. The den (dark entrance, spoil heap and clods) is built from primitives in `src/missions/Wildlife.ts`.
- **Station rifle** (`public/assets/models/rifle.glb`, 924 KB, 15,118 triangles). A generic bolt-action sporter with a 3-9x40-style scope, about 1.07 m long: a walnut stock with a raised comb, a cheek piece and a little cast-off, a raked pistol grip with a black grip cap, a rounded fore-end with a dark tapered tip, checkered grip and fore-end panels and a satin oil finish; a black rubber recoil pad; a round blued receiver with an ejection port, a bright bolt with its handle bent down on the right and a round knob, a sporter-taper barrel with a recessed crown, hinged bottom metal with a trigger guard and a curved trigger, two sling swivel studs, and two rings on bases carrying the scope (one-inch tube, flared objective bell, power ring, elevation and windage turrets, dark coated lenses). Generated in headless Blender by `scripts/blender/rifle.py` with the same part builders, procedural Cycles materials and baking as `props.py` (three materials: walnut 2048 px, steel 2048 px, rubber 512 px, WebP). Not modelled on any real make; no downloads, scans, logos, markings or text. Compressed with gltfpack. Used for the rifle on the cabin rack and the rifle in your hands; if it fails to load, the primitive version below is used.
- **Cartridge box and meat, fallback rifle** (`src/world/ItemModels.ts`). The fallback rifle is built in code from extruded and primitive shapes. The cartridge box label is generic text drawn on a canvas. The scope view is CSS (a black ring and a duplex reticle). The shot, bolt and bear sounds are synthesized with the Web Audio API (`AudioEngine.ts`).
- **Station generator** (`public/assets/models/station_generator.glb`, 607 KB). An open-frame standby generator on a timber skid sled, and the corrugated steel roof of its lean-to, generated in headless Blender by `scripts/blender/props.py`. Generator 17,618 triangles: chamfered runners and cross-boards, a tubular frame with lifting eyes, a single-cylinder air-cooled engine (finned cylinder, recoil starter with T-handle, air cleaner with grille), alternator with vented end bell, fuel tank with filler cap and float gauge, a control panel (hour meter, run lamp, switches, breakers, twist-lock outlets, ground lug, cable gland), muffler with perforated heat shield, and rubber mounts. Roof 8,040 triangles. Faded olive paint with chips, rust, grime and oil. Every texture is baked in Cycles from procedural shaders in the script: no downloads, scans or generated images, and no logos, branding or readable text. Compressed with gltfpack (`-cc -kn -km`, WebP textures). The lean-to posts, the cable to the cabin and the snow packed into the air intake are built in code (`src/missions/Station.ts`); if the model fails to load, a simple box version is used.
- **Cabin bunk** (`public/assets/models/bunk.glb`, 238 KB, 14,884 triangles). A hand-built timber bunk with slats, a thin striped ticking mattress with button tufts, a pillow, a heavy wool camp blanket draped by a cloth simulation with the top folded back (our own charcoal and ochre end stripes, not a copy of any well-known blanket pattern), and a rolled canvas sleeping bag with leather straps at the foot. Generated by `scripts/blender/props.py` the same way as the generator, with textures baked from procedural shaders.
- **Camp hatchet** (`public/assets/models/hatchet.glb`, 149 KB, 4,860 triangles). A generic short hatchet: an oval, oiled hickory handle (S-curve, slim throat, flared butt swell) hung with a wooden wedge and a steel cross-wedge in a forge-blackened, hammer-textured head, worn to bare steel toward a bright honed convex edge. Generated in headless Blender by `scripts/blender/hatchet.py` with the same part builders, procedural Cycles materials and baking as `props.py` (two materials, 1024 px WebP textures). No downloads, scans, logos or text. Compressed with gltfpack. Used for the pickup in the drop crate and the hatchet in your hand; if it fails to load, a simple version built from primitives is used.
- **First-person hands** (`public/assets/models/hands.glb`, 124 KB). A right hand and forearm on a 17-bone rig (forearm, hand, three bones per finger and thumb) with three skinned meshes: five-finger insulated gloves (6,964 triangles), mittens (4,476) and a bare hand (6,964). Generated in headless Blender by `scripts/blender/hands.py` with the same distance-field method as the animals; the left hand is the same model mirrored in the game. The glove fabric, the pebbled palm patch, the stitching, the ribbed cuff, skin, nails and snow are shaded in code (`src/player/Hands.ts`) from region masks stored in the vertex colours; the parka quilting and fleece are canvas textures. No external textures, scans or generated images. The bare hand is deliberately simple (no creases or modelled nails). The pickup models for the gloves and mittens are built from primitives in `src/world/ItemModels.ts`.
- **Other textures.** Grass cards, signboards, paper notes, river normals and the topographic map, all drawn procedurally.
- **Game icon** (`public/icons/`, linked from `index.html` and `manifest.webmanifest`). A white zero over a misty spruce valley and mountains, with a short orange bar. Supplied by the author; only resized here (macOS `sips`, 512, 192, 180, 48 and 32 px). **To confirm before submitting:** who made the original image and with what tools, and that it may be used in the entry.
- **Structures.** The cabin, shed, footbridge, relay tower, research camp, landing-zone markers, signposts and the fallback helicopter are built from primitives in code.
- **Small items.** Item models for the compass, map, batteries, water bottle, food, first-aid kit (green with a white cross; the Red Cross emblem is deliberately not used), blanket, tablets, rope, fuse and flare. New for Below Zero: parka, wool hat, gloves, mittens, dry base layers, hand warmers, firewood and the camp stove, the hatchet, the match tin and the snare wire, plus the woodpile beside the cabin.
- **Scenery.** The sky dome, stars and aurora, the distant mountain ranges, the forest beyond the map (billboards from a silhouette atlas painted in code), the river's shelf ice, snow cover on every surface, falling snow, breath vapour and screen-edge frost are shaders and procedural geometry.
- **Audio.** All sound is synthesized live with the Web Audio API (`src/audio/AudioEngine.ts`): wind and blizzard howl, blowing snow, river, snow footsteps, radio static, helicopter, stove, campfire, chopping and the music drones. No audio files are used.
- **Fonts.** The system font stack only. No web fonts are downloaded.

## Names

"Caribou Fork Research Station", "Relay Tower 3" and every other place and character name are fictional. "Alaska Range foothills" describes the kind of country, not a real site. The game does not use any real organization's branding. Real agencies (CDC, NWS, FEMA/Ready.gov, American Red Cross, NPS) are named only as cited sources, with links, and no logos.
