# AI Disclosure

This file states plainly how AI tools were used to make STRANDED: Below Zero.

## Tools used during development

- **Claude Code (Anthropic, Claude Opus 5.5)** was used as a coding agent, directed by the author. For Below Zero it did the following:
  - Planned the winter edition from the author's brief, and the author approved the plan.
  - Copied the original STRANDED project into this separate folder. The original was not modified.
  - Wrote the winter changes in TypeScript, GLSL and CSS: snow cover, snowfall, the blizzard, breath, frost, the cold survival model, the stove and firewood, the carbon monoxide hazard, the new decisions, the assessment and the checklist.
  - At the author's request, reworked the world from a snow-covered Pacific Northwest forest into the Alaska backcountry: procedural boreal trees, open muskeg, river shelf ice, distant mountain ranges, subarctic December daylight and temperatures, and aurora. After the author pointed out that the helicopter view showed a square of trees in empty snow, added the forest beyond the map, carried the river and terrain past the map edge, and unified the fog; then, when the author said it looked weird, made the outer forest dense stands with open muskeg between them, smoothed the land beyond the map and cleared the air.
  - At the author's request, added a hotbar at the bottom right (square, dark grey, see-through slots) with keys 1–9.
  - At the author's request ("axes to chop down trees and build a fire", hunting, realistic animals), added the hatchet, felling dead spruce, green-pole fire bases, the campfire, snares on hare runs, cooking, and wildlife. The author picked moose, caribou and snowshoe hares, snares, and dead wood plus campfire from options Claude offered after checking which animals live in interior Alaska in winter. The animal models were built by a Python script run in headless Blender (`scripts/blender/animals.py`), not by a generative model. The safety advice behind these features was checked against the U.S. Army survival manual FM 21-76 and Alaska Department of Fish and Game pages (see `SOURCES.md`).
  - At the author's request, made the game icon and favicon from an image the author supplied, raised the contrast of the menu disclaimer, added an orange marker beside the selected menu option, gave the menu drifting snow, wind and a slow camera, and redid the foliage textures so tree branches no longer look fragmented.
  - At the author's request, added first-person hands built from code: bare hands that change to mittens and parka sleeves, holding the selected item, drinking, eating, the map, warming at a fire, trembling when cold and collecting snow.
  - At the author's request ("completely overhaul the first-person hand system"), replaced the primitive hands with a rigged hand model built by a Python script in headless Blender (`scripts/blender/hands.py`, not a generative model): gloves, mittens and a bare hand on one 17-bone rig, a separate viewmodel camera with its own field of view, a grip solver that closes the fingers around each held item, items attached to the hand bone, and new animations. The author chose separate gloves (crate) and mittens (cabin) and generating the hands in Blender from options Claude offered.
  - At the author's request (a five-chapter story outline with four endings), restructured the scenario into The Drop, The Warning, Cut Off, The Last Signal and Extraction, and added the station generator, the welfare flight (Sheltered ending), the drivable snowmachine (Self-Rescue ending) and the "Lost" ending. The returning helicopter and pilot follow the author's suggestion. Claude added the "way-out" decision, which rates riding out without telling anyone as risky, using the trip-plan and stay-put guidance already cited.
  - On 2026-12-19, at the author's request: carrying limits and a hotbar-only pack, a longer and harder rescue chain with a second night, named expeditions with checkpoints and Save and Quit, an instant start, the station generator and bunk models and a camp hatchet model (all Python scripts in headless Blender; the hatchet by a Claude sub-agent), trees that visibly fall when felled, a hand grip with the palm turned in and items facing the player, a map that shows the player and the current objective, the "Choose your way out" decision with plan-specific objectives, the welfare flight moved to day 4, and a trimmed objective panel. The author asked for each of these; Claude proposed how and the author chose among options where there was a choice.
  - Helped the author create the private GitHub repository and set up hosting on Cloudflare Pages (the author created the Cloudflare project and connected it).
  - Updated the tests and the automated playthroughs, ran them, inspected the screenshots and fixed the bugs it found.
  - Wrote this documentation.
- **Research sub-agent (also Claude).** It fetched and read the official pages listed in `SOURCES.md` on 2026-12-18 (CDC, National Weather Service, Ready.gov/FEMA, American Red Cross, National Park Service, USDA Forest Service; later the same day, Alaska Department of Fish and Game pages and FM 21-76) and extracted short supporting quotes. Advice it could not confirm is listed under "Not verified" and is not used in the game.
- The original STRANDED (see `ORIGINS.md`) was built the same way. Its pine tree and helicopter models came from Python scripts run in Blender through the Blender MCP add-on. No paid generation features were used.

## What AI was **not** used for

- **Runtime.** The game makes no AI or LLM calls and uses no paid APIs. Decisions are judged by deterministic, hand-written rules (`src/decisions/catalog.ts`).
- **Assets.** Claude did not use a generative model to produce any image, texture, model, sound or voice in the game. The game icon was supplied by the author (see `ASSETS.md`); the author should state here how it was made. Third-party assets are CC0 scans from Poly Haven (see `ASSETS.md`). Everything else is procedural code.
- **Results.** No playtest data, statistics, testimonials or claims about learning outcomes were produced, by AI or otherwise. None exist. Performance figures in `DEVELOPMENT.md` were measured on the development machine and are labelled with their conditions.

## Human responsibility

The author directed the project, set its constraints and owns the result. Before submitting, the author should:

1. Read and play the build themselves.
2. Review `SOURCES.md` and the in-game educational text (`src/education/principles.ts`, `src/education/checklist.ts`, `src/decisions/catalog.ts`) for accuracy, especially the items flagged for expert review.
3. Confirm Hackstead: Winterfest's rules on AI assistance and on reusing earlier work. Search results quoting the Devpost page (which blocks automated reading) say that libraries, APIs and AI tools are allowed but the project has to be yours, and that everything must be built during the hackathon. STRANDED, which Below Zero reuses, was also started during the event window (see `ORIGINS.md`). Read the official page yourself to confirm.
