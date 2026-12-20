# Devpost Submission Draft: STRANDED: Below Zero

> Draft for the author to edit. Fill in the bracketed parts. Do not add playtest results, learning outcomes or statistics unless you have actually collected them.

**Tagline:** Survive three days and a blizzard night in the Alaska backcountry, then learn exactly which of your decisions kept you alive.

**Elevator pitch:** A researcher stranded for 3 days in the Alaskan backcountry due to a broken relay tower from a blizzard. Survive the cold, hunt for food, and call for a rescue. See which decisions kept you alive.

**Event:** Hackstead: Winterfest. Theme: Winter Emergency Services.

**Play it:** https://stranded-below-zero.pages.dev (desktop browser with WebGL2, keyboard and mouse).

**Code:** https://github.com/alex172617/stranded-below-zero

**Creator:** Alexander Goyen

**Video:** [YouTube link, 3–5 minutes]

## How to try it (for judges)

- Open the link in desktop Chrome. No login or install; the first load downloads about 53 MB. Click New Expedition, then Begin (the name is filled in).
- Controls: WASD to move, mouse to look, E to interact, 1–9 to take an item in hand, E to use the item in hand (drink, eat, fire the rifle), Q to drop it, X to put it away, M for the map, Esc to pause. Pause → Objective shows the whole road home; How to Play lists every control.
- A full run takes a while. Pause → **Save and Quit** keeps your place, and Continue on the main menu resumes it.
- The quickest look at the assessment: on a new run, light the camp stove inside the cabin and leave it burning at bedtime. The run ends as Lost and the assessment explains carbon monoxide with its CDC source.

## Inspiration

Winter emergencies are usually not one dramatic moment. They are a chain of ordinary decisions: whether to put the hat on now, whether to bring in more firewood before dark, whether to run a camp stove indoors because it is cold. Agencies like the CDC, the National Weather Service, Ready.gov and the Red Cross publish clear guidance, but reading a list is different from choosing under pressure. We wanted a game where those choices have consequences you feel, followed by a debrief that explains each one and links to the official guidance.

## What it does

A helicopter drops you at a remote research station in the Alaska backcountry in December to find out why a relay tower has gone silent, with pickup in three days. That first evening the cabin radio carries a storm watch: a blizzard tomorrow night, another system behind it, and nobody can hear you while the relay is down. Your goal is to survive, get word out and get home, over three days (Establish Survival, Restore Communications, Escape) with one way home. To get there you have to:

- put on the right layers and keep them dry;
- on the first afternoon, with three hours of light, put shelter and heat first: reach the cabin and light the stove, then hunt (snare or rifle), cook the meat through, and get water by melting snow or treating it, not eating snow, before a night that lasts until after 9 a.m.;
- at first light, cross a half-frozen river and inspect Relay Tower 3 (the pilot's map marks it);
- avoid running a camp stove indoors (carbon monoxide);
- on day 2, fetch a fuse, a spark plug and fuel from three buildings, repair the relay and send an accurate distress call;
- learn that the weather holds the helicopter, and prepare for the blizzard night (fuel, dry clothes, food, water);
- on day 3, walk to the evacuation zone and signal the helicopter with a flare;
- keep yourself fed and warm along the way: the station has little food, so fell dead spruce for firewood, set snares and hunt with the station rifle, and cook the meat through. A field guide card explains each need (water, food, heat, sleep) the first time it matters;
- handle wildlife the way ADF&G and the NPS advise: back away from a moose or bear; run from a charging moose and get a tree between you; stand your ground through a bear's bluff charge; if knocked down, curl up or play dead and stay down until it has gone, and fight back only if a bear's attack goes on.

The survival systems are connected and shown plainly on the HUD:
- body heat depends on wind chill (the NWS formula), clothing insulation and wetness;
- wet clothing loses most of its insulation;
- frostbite risk rises faster without a hat, and fastest with bare hands (mittens protect better than gloves, but are clumsier);
- stove fuel burns on the game clock.

A **Decision Engine** records 24 kinds of decisions and judges each one in context: weather, wind chill, daylight, your condition, your gear and your location.

At the end, a **Survival Assessment** gives you:
- a **preparedness score out of 100**, broken down by area;
- what you did well, what put you at risk, and what to do differently;
- a decision timeline;
- a printable **winter preparedness checklist**.

Every real-world principle links to its source. It is kept visibly separate from the "In this simulation" note, which explains how the game simplifies it.

## How we built it

Below Zero is built on STRANDED, a wilderness survival simulator the author started during this same event, just before Below Zero. ORIGINS.md lists what was reused and what is new.

- Three.js (WebGL2), TypeScript and Vite. There is no backend, no accounts and no runtime AI.
- The world is an Alaskan valley: procedural boreal trees (white and black spruce, paper birch, dead spruce, willow), open muskeg, shelf ice on the river, forest that carries on past the map to the foothills, and mountain ranges out to about 11 km with rock detail shaded per pixel and haze that follows the weather. The low December sun, long twilights and aurora follow about 62° N.
- Snow is a shader injected into every material: it settles on upward-facing surfaces and is masked out of building interiors. Terrain snow has packed trails, drifts and glints. Falling snow is GPU billboards with wind drift. The blizzard is whiteout fog plus a howling wind synthesized with Web Audio.
- The survival model, Decision Engine and evaluators are plain, deterministic TypeScript, covered by unit tests.
- Automated headless-Chrome playthroughs run three routes (careful, mixed, risky) from the main menu to the assessment; 68 unit tests cover the survival model, the Decision Engine, carrying limits and saves.
- Models that are not CC0 scans (the helicopter, moose, caribou, grizzly, hare, the first-person hands, the generator, the bunk, the hatchet, the rifle, the water bottle, camp stove, fuel can and meat) are built by Python scripts in headless Blender, not by generative AI.
- Progress saves in the browser each morning and on Save and Quit; nothing is sent anywhere.
- Hosted as static files on Cloudflare Pages.
- On first launch, a graphics preset is chosen from the GPU and CPU: ordinary laptops start on a lighter setting, and high-end GPUs start on Ultra (full native resolution, longer view distance, denser forest).

## Challenges

- Making snow cover everything (trees, rocks, roofs, props) without hand-authoring each asset, while keeping it out of building interiors.
- Balancing the cold so that it is dangerous and readable but not hopeless, and so that preparation visibly changes how the night goes.
- Keeping educational claims honest. Every claim was checked against the source page, unverifiable advice was left out, and game mechanics are labelled as simplifications.

## What we learned

One of the biggest things I learned throughout this project was how to connect Blender and Claude through the MCP. Before this Hackathon, I would use the 3d models Claude generated by itself for my other projects. With my newfound knowledge, I can make way higher quality assets to import into my games and whatever else I build in the future. I am also planning on updating my other sites with these higher-quality 3d models Claude generates with blender.

## What's next

- Real playtesting with players, then tuning based on what they found unclear.
- Real-device testing on Chromebooks and older laptops. It has not been possible yet.
- A car-stranding scenario, since many winter emergencies happen on the road.

## Built with

three.js, TypeScript, Vite, Vitest, Playwright, Web Audio API, Poly Haven (CC0 assets), Blender (headless, scripted: the helicopter, the animals, the first-person hands, the generator, the bunk, the hatchet, the rifle and the field items), Cloudflare Pages (hosting)

## Disclaimer

STRANDED: Below Zero is a simulation for practicing decision-making. It does not replace first-aid training, professional instruction or emergency services.
