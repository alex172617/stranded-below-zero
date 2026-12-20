# Origins: what came from STRANDED and what is new

STRANDED: Below Zero is a winter edition of **STRANDED**, a wilderness survival simulator by the same author, which the author started during the Hackstead: Winterfest event window (December 6–20, 2026), just before Below Zero. Below Zero lives in its own folder and repository. The original project was not modified.

The original was copied on 2026-12-18 as the starting point. Everything listed under "New for Below Zero" was written during Winterfest. Both projects were therefore built during the event (see AI-DISCLOSURE.md).

## Reused from STRANDED (unchanged or nearly unchanged)

| Area | Files |
|---|---|
| Engine core | `core/` (state machine, EventBus, seeded Random, Noise, asset loader), `physics/Collision.ts`, `player/` (input, movement, footsteps), `interactions/` |
| World | Mission layout (`Layout.ts`: landmarks, river course, trails), the heightfield code (`Terrain.ts`), the tree generator's mesh code, structures (cabin, shed, bridge, tower, camp, landing zone), helicopter model and airspace clearance, `World.ts` |
| Decision Engine | `decisions/DecisionEngine.ts`: context snapshots, deterministic evaluation, linked consequences, category scoring |
| UI | Map renderer, tower panel puzzle, modal system, report layout (route map, timeline), menu and panel animations, grey hover states |
| Tooling | Vite and TypeScript setup, asset fetch script, perf and screenshot scripts |

## Changed for winter

| Area | What changed |
|---|---|
| Environment (`environment/Environment.ts`) | Rewritten. December daylight at about 62° N: sunrise 10:10, sunset 15:45, a sun that stays under 5° high, and long twilights. Air around −20 °C with a small daily cycle and clear-night cooling. NWS wind chill. Seeded weather schedule: a clear arrival that clouds over within minutes, then an overnight blizzard that `triggerStorm()` pulls forward when you reach the cabin, clearing before dawn. Clear subarctic air with long views; whiteout fog in the storm; GPU snowfall with wind drift. Rain and lightning removed. |
| Snow rendering (`rendering/Shared.ts`, `world/TerrainMaterial.ts`) | Snow settles on upward-facing surfaces of every object, with snow-free building interiors. Snow-covered terrain with packed trails, drifts and glints. Foliage snow lies in clumps and looks the same from every side of a tree. |
| Landscape: Alaska instead of the Pacific Northwest (`world/Forest.ts`, `world/TreeGenerator.ts`, `world/GroundCover.ts`, `world/Terrain.ts`, `world/FarTerrain.ts`, `world/River.ts`, `world/Sky.ts`) | The old-growth fir, cedar, hemlock and ponderosa pine forest is replaced by boreal species: narrow white spruce, stunted and leaning black spruce, leafless paper birch and fire-killed dead spruce. Stands vary across the map: open muskeg with scattered black spruce, mixed spruce and birch, dense spruce along the river, and an old burn. Willow thickets and dry tussocks stand out of the snow. The hills that walled in the valley are lowered, and the horizon is a new mountain range up to about 11 km away, highest to the north-west, with rock and gullies shaded per pixel and haze that follows the weather. The river has snow-covered shelf ice along both banks around an open lead. Aurora on dark, clear nights. The menu looks out over the valley from the ridge. Outside the map the forest carries on to the foothills as billboard trees (`world/FarForest.ts`), the river continues and freezes over, and the land meets the map's edge without a seam, so the helicopter approach no longer shows a square of trees in empty snow. |
| Survival (`survival/Survival.ts`) | Rewritten around effective temperature, clothing insulation, wetness reducing insulation, frostbite risk, carbon monoxide, deep snow and a heated shelter. The cold-stress and frostbite curves are tuned for Alaskan air (wind chill around −25 to −40 °C). |
| Mission (`missions/Mission.ts`) | Rewritten as "Whiteout at Caribou Fork": five chapters, storm warning by radio, wood stove with fuel on the game clock, woodpile, melting snow, camp stove (carbon monoxide), overnight bed-down whose outcome depends on preparation, helicopter grounded by weather or darkness. |
| Decisions (`decisions/catalog.ts`, `types.ts`) | 24 decision types. The first winter build had 18: 8 new (carbon monoxide, getting water from snow, overnight preparation, staying put or moving, wet clothing, frostbite, overexertion, freezing water) and 2 removed. Six more came with bushcraft and wildlife (work pace while felling, fire base, setting snares, moose encounter, bear encounter, the hunting shot). New categories: staying warm and dry, shelter and storm decisions. |
| Education (`education/principles.ts`) | Rewritten for winter, sourced from CDC, NWS, Ready.gov, the Red Cross and NPS. Each principle keeps a separate "In this simulation" note. |
| Items | Parka, hat, mittens (worn), dry base layers, hand warmers, firewood, camp stove, with procedural models and icons |
| HUD | Body heat, temperature and wind chill, insulation, frostbite warning, frost at the screen edges, breath in cold air |
| Audio | Blizzard howl, blowing-snow hiss, indoor wind rumble, snow footsteps, stove crackle when lit |
| Assessment (`ui/Report.ts`) | Preparedness score out of 100, what you did well, what put you at risk, what to do differently, a key separating real guidance from game mechanics, and the checklist with related lines highlighted |
| Menu and style | STRANDED / BELOW ZERO title, navy and ice palette with orange kept for emergencies, Preparedness Checklist panel, winter How to Play, graphics preset auto-detection on first run |

## New files

- `src/education/checklist.ts`: winter preparedness checklist (home, car, before going out, if stranded, warning signs), each line linked to its source
- `src/ui/Checklist.ts`: checklist view with local ticks and print
- `src/rendering/Breath.ts`: breath vapour sprites
- `src/tests/education.test.ts`: checks that every checklist line and every cited page is sourced and listed in SOURCES.md
- `ORIGINS.md` (this file)

## Removed or disabled

- Rain, puddles, wet-surface sheen, lightning and thunder
- The ridge lightning-exposure decision, and the rain-swollen deep-water decision (replaced by the freezing-water decision)
- Fern, mushroom and exposed-root ground cover (buried under the snow). The fern and root models are no longer fetched or loaded, which removes about 7 MB from the download.
- The Pacific Northwest trees: Douglas-fir, western red cedar, hemlock and the Blender-built ponderosa pine. The pine model (`pnw_pine.glb`), its Blender script and the Japanese cedar bark texture are not in Below Zero, which removes about 5.7 MB more.
