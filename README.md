# STRANDED: Below Zero

**An interactive winter emergency survival simulator.** A winter edition of STRANDED, built for Hackstead: Winterfest (theme: Winter Emergency Services).

**Play it in your browser: https://stranded-below-zero.pages.dev** (a desktop browser with WebGL2, tested in Chrome; keyboard and mouse; the first load downloads about 53 MB).

It is December in the Alaska backcountry. A helicopter drops you at Caribou Fork Research Station, far from any road, to find out why Relay Tower 3 has gone silent; it will be back for you in three days. That evening the station radio carries a storm watch: a blizzard tomorrow night, a second system behind it, aircraft grounded, and nobody can hear you while the relay is down. Your goal is to survive, get word out and get home.

| Day | What happens |
|---|---|
| 1. Establish Survival | The drop-off by helicopter, with about three hours of light left. The pilot hands you the station map, with Relay Tower 3 marked across the river. Put on winter clothing, then shelter and heat first: walk to the ranger cabin and light the stove. Then make camp before dark: collect and purify water, hunt (a hare from a snare, or game with the station rifle), cook it and eat it, bring in firewood, and sleep through the first night. The tower waits for daylight. |
| 2. Restore Communications | At first light, cross the river and inspect Relay Tower 3: its fuse is blown, the hut generator's spark plug is cracked and its tank is dry. Fetch the parts: the spare fuse from the cabin shelf, a spark plug from the Equipment Shed, fuel from the Abandoned Research Camp. Keep fed, watered and warm on the way. Repair the relay and send the distress call. Dispatch copies, but the blizzard is already over the pass: nothing flies until it has gone. Prepare for the night: the cabin and its stove, or the unheated relay hut. |
| 3. Escape | The morning after the blizzard: warm up, eat and drink. Dispatch radios the extraction coordinates: the Landing Clearing, where you were dropped off. Walk there, light a flare when the helicopter circles, and board. |

There is one way home: the helicopter that dropped you off picks you up at the Landing Clearing on the third morning (**Rescued**). The cold, the river, carbon monoxide or wildlife can end the expedition first (**Lost**).

Every meaningful choice is recorded by a deterministic **Decision Engine**. At the end, a **survival assessment** gives you:
- a preparedness score out of 100;
- what you did well, what put you at risk and what to do differently;
- a decision timeline;
- a printable winter preparedness checklist.

Each real-world point links to its source: FEMA/Ready.gov, the National Weather Service, the CDC, the American Red Cross, the National Park Service (including bear safety), the U.S. Fish and Wildlife Service, the Alaska Department of Fish and Game (moose and bear safety, snowshoe hares, firearm safety, shot placement, game meat) or the U.S. Army survival manual FM 21-76 (fire on snow, snares).

> STRANDED: Below Zero is a simulation for practicing decision-making. It does not replace first-aid training, professional instruction or emergency services. Survival values are simplified game mechanics, not medical predictions. In a real emergency, call your local emergency number.

## Run it

Requirements: Node.js 20 or later (developed on 22.19), and a desktop browser with WebGL2 (tested in Chrome on macOS). No login, no server code and no API keys.

```bash
npm install
npm run assets:fetch   # downloads the CC0 textures and models from Poly Haven; skip if public/assets is present
npm run dev            # http://127.0.0.1:5173/
```

Production build. The output is static files that any static host can serve.

```bash
npm run build          # typecheck plus Vite build into dist/
npm run preview        # serves dist/ at http://127.0.0.1:4173/
```

Tests:

```bash
npm test               # unit tests (Vitest)
npm run e2e            # careful playthrough in headless Chrome, menu to assessment (needs the dev server)
npm run e2e:mixed      # partial gear, eats snow, wades the ford, changes into dry layers
npm run e2e:risky      # camp stove indoors overnight: ends in failure, then the assessment
npm run perf           # frame-time sampling at fixed viewpoints
```

The browser scripts use Playwright with the installed Chrome (`channel: 'chrome'`). Set `URL=...` to point them at another server, such as the production preview.

## Controls

| Action | Key |
|---|---|
| Move / look | W A S D / mouse (click the scene to capture the mouse) |
| Sprint / crouch (keep still: play dead) / jump | Shift / C or Ctrl / Space |
| Knocked down by a moose or bear: curl up or play dead / fight back (only if a bear's attack goes on) / get up once it is well away | hold C, no movement keys / E or left mouse / W |
| Interact | E |
| Pack slots: take an item in hand, the same number again puts it away (the map opens; the flashlight switches on, the compass is raised and the rifle comes up as you take them). You hold one item at a time | 1 – 9 |
| Use the item in your hand (drink, eat, light a flare, fire the rifle...), when nothing to interact with is in focus | E |
| Put away the item in your hand | X |
| Drop the item in your hand (Shift: the whole stack) | Q |
| Map (no "you are here" marker) | M |
| Compass | G |
| Flashlight | F |
| Pause | Esc |
| Rifle, once found: it comes up aimed through the scope while in hand. Load / aim / fire / hold breath (standing still; Shift while walking lowers it to run) | R / mouse or trackpad / E or left mouse / Shift |

## How the winter systems connect

| System | What raises it | What lowers it | What it affects |
|---|---|---|---|
| Body heat | Moving, a heated cabin, standing by the stove, hand warmers, the blanket, warm water | Wind chill (NWS formula), low insulation, wet clothing, wading, eating snow | Below 25: health damage (simulated hypothermia), slower movement, no sprinting |
| Insulation | Parka, hat, mittens (worn when picked up) | Wetness: wet clothing keeps about a third of its insulation | How fast body heat falls |
| Wetness | Falling snow without a shell, deep snow, wading, sweating while sprinting warm | The stove, a heated room, dry base layers | Insulation |
| Frostbite risk | Severe wind chill; fastest with bare hands, faster with gloves than mittens or with no hat | Shelter, hand warmers, getting out of the wind | Health damage at 100 |
| Energy / hydration | Food (two ration bars in all: one you arrive with, one on the cabin shelf; snared hare or hunted meat, cooked, is how you get through two nights); water (melted snow or treated river water) | Time, effort, deep snow, and more in the cold | Below 35 energy the body makes less heat and loses more; health when empty; overnight recovery |
| Pack | Nine slots; identical items stack up to a per-item limit (two armloads of firewood, one fuel can, two loads of meat, twenty cartridges a slot); clothing being worn takes none. 25 kg at most, clothes and kit included | Q drops the item in your hand (Shift+Q the stack) | A full or too-heavy pack refuses new items, and says which; over 14 kg you slow down, from 10% to 30% at the limit |
| Stove fuel | Firewood: about 4 game hours per armload, from the woodpile outside or felled dead spruce | Burns on the game clock | How warm the cabin stays, and how the night goes |
| Campfire | Matches and tinder, kindling (dead twigs, by hand) and firewood (fell a dead spruce with the hatchet), on a base of green poles cut from a young spruce | About 1.5 game hours per armload; faster in wind and snow. Without a pole base it sinks into the snow and dies in minutes | Warms and dries you within a few meters, much less in wind. Melts snow in the camp-stove pot and cooks food |
| Chopping | Felling a dead spruce | Opening the parka and pacing the work keeps you dry; working fast zipped up soaks your layers in sweat | Wetness, energy |
| Food from snares | Snare wire set on a hare run (packed trails with tracks); checked a few game hours later | Snares do not always catch | A hare must be cooked (campfire or stove) before eating: a big energy meal |
| Wildlife | Moose browse in the river willows, caribou graze on open ground, snowshoe hares sit on their runs, and one grizzly, disturbed from its den, roams the slopes near it | Caribou and hares run from you. A crowded moose stops feeding, lays its ears back, raises the hair on its hump and walks toward you, then charges; most charges are bluffs that pull up short. The grizzly watches you; running sets it chasing; it may follow you as you back away (stop and hold your ground) or bluff charge, stopping a few feet short before it turns away. Animals speed up and brake rather than starting and stopping dead | Run from a charging moose and get a tree between you: it soon gives up. If a moose or the bear makes contact you are knocked down. Against the moose, curl up (hold C, keep still) and it walks off; against the bear, play dead the same way and the attack ends; struggling keeps either one attacking, and if the bear's attack goes on, fight back (E or left click). Get up only once it is well away, or it comes back |
| Hunting | The station rifle (wall rack in the cabin, unloaded) and eight cartridges on the shelf. Aim through the scope; sway grows with cold, tiredness, mittens and moving, and holding your breath steadies it | A hit behind the front shoulder kills (the animal runs a short way first); a hit elsewhere wounds it, and it leaves a blood trail. A wounded moose close by charges; a shot grizzly charges | Butcher a carcass with the hatchet for heavy loads of raw meat; cook it through before eating. A rifle kept in the heated cabin for hours ices up outside until you work the bolt |
| Your hands | Rigged hands: bare, then charcoal insulated gloves from the crate, or the warmer mittens from the cabin (swap from the hotbar). Fingers close around whatever you hold. Snow builds up on them outdoors | Heat melts the snow | Shown, not simulated, except that fine work (matches) takes half as long again in mittens. They tremble as body heat falls, reach toward a fire and hide when your hands are empty |
| Relay Tower 3 | The control panel in the equipment hut: fit the fuse, the spark plug and a can of fuel, pull-start the hut generator, close the breaker, lock the emergency channel, compose the call | Nothing: its state is kept between visits | The only way to reach Dispatch. The cabin radio runs on its own battery and receives, but transmits only through the relay |
| Carbon monoxide | A camp stove burning indoors | Fresh air | Headache, dizziness, slower movement, then health damage. Sleeping with it burning ends the run. |

Weather follows a seeded schedule: a clear, deeply cold arrival (about −20 °C) and a clear first night; on the second afternoon cloud, flurries, snow and then a blizzard (whiteout fog, howling wind, heavy snowfall) that blows through the second night and clears before the third dawn. Daylight follows December at about 62° N, south of the Alaska Range: sunrise 10:10, sunset 15:45, and a sun that never climbs above about 5°. The world is a snowbound valley of spruce, birch and open muskeg, with a half-frozen river, distant mountain ranges and, on dark clear nights, the aurora.

## Privacy

No accounts and no network calls at runtime, other than loading the game's own files. No analytics and no personal data. Settings, your named expeditions, past assessments and checklist ticks are kept only in your browser's `localStorage` (`bz.settings.v1`, `bz.expeditions.v1`, `bz.reports.v1`, `bz.lastSeed`, `bz.checklist.v1`). Expedition names are left out of exported assessments.

**Expeditions and seeds.** You name an expedition before it starts, and Replay Expedition lists them with their attempts, last result and best score. Behind each name is a random seed that generates that expedition's landscape: the shape of the hills, where the forest and dead wood grow, where animals turn up, and small shifts in the weather timing (the start time by up to 10 game minutes, the cloud, snow and blizzard by a few game minutes each). The station, the trails, the supplies and the story are authored and the same on every expedition, so every one can be completed.

**Objective.** The objective panel (top left) shows the current task and what it needs, plus a line on why where that is not obvious (the cabin and stove on day 1, the tower, the repair, the blizzard night, the walk out). Pause → **Objective** shows the whole road home, ticked off as you go.

**Field guide.** The first time a need matters, a card (top right) explains how to meet it: using the pack, keeping the stove fed, getting water (drinking, melting snow, treating river water), food (rations, snares, the rifle, cooking), warming up, and getting through the night. Each topic appears once per expedition.

**Wildlife.** A grizzly disturbed from its den may follow you, bluff-charge or attack. If it knocks you down there is no running away: play dead (hold C, keep still) and the attack ends; if it goes on, fight back (E or left click). A moose that knocks you down stomps until you curl up and hold still. Either may come back if you get up while it is still close.

**Map.** The pilot hands you the station map at the drop-off. M opens it: it shows an arrow for where you are and which way you face, and a soft orange disc on the place your current objective sends you (the tower, the cabin, the shed, the camp, the Landing Clearing).

**Saving.** Progress is saved automatically, in this browser only, each time you wake after a night and when each day begins. Saves made before the three-day story (December 20, 2026) cannot be continued. **Save and Quit** in the pause menu saves where you stand and returns to the menu (not while the helicopter is in the air, while felling a tree or with the camp stove burning; then it offers to quit to your last save instead). Quitting is not counted as an attempt. The main menu offers **Continue** for the expedition you played last; Replay Expedition lists every expedition with Continue, Start over, Rename and Delete. After a loss, the assessment offers to continue from the last save; every attempt still counts. **Suggest a name** fills in a made-up name. A save keeps the clock and weather, your pack, body state, decisions, the story and repairs, items taken or set down, trees felled, campfires and set snares; animals and carcasses and radio lines that were still playing start fresh when you continue.

## Documentation

- [ORIGINS.md](ORIGINS.md): what came from the original STRANDED and what is new in Below Zero
- [SOURCES.md](SOURCES.md): every page used, with supporting quotes, access dates, and what could not be verified
- [DEVELOPMENT.md](DEVELOPMENT.md): architecture, tests run, measured performance, limitations
- [ASSETS.md](ASSETS.md): third-party assets, their licences and how they were modified
- [AI-DISCLOSURE.md](AI-DISCLOSURE.md): how AI tools were used
- [DEVPOST.md](DEVPOST.md): submission write-up draft
- [DEMO-SCRIPT.md](DEMO-SCRIPT.md): a 3-minute demo walkthrough

## Licence

The code is released under the MIT License (see [LICENSE](LICENSE)). Third-party assets are CC0 (see ASSETS.md).
