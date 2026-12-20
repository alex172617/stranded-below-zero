# Demo Script (about 3½ minutes)

The recorded demo of STRANDED: Below Zero follows this script. Hackstead asks for a 3–5 minute video, so it aims for about 3:30–3:50. Upload the finished video to YouTube (public or unlisted) and paste the link into Devpost.

**How the submitted video was made.** Headless Chrome played the real game, driven by a script through the same debug hook the automated playthroughs use (`window.__LT__`): the careful route, seed 12345, the Ultra graphics preset at 1920×1080. Chrome's own screencast frames and the game's Web Audio output were recorded on one clock. Long walks and waits are cut out: skipped walks still happen in game, in short teleport steps so every trigger fires, and the waits for the blizzard, the second night's take-off and the helicopter's approach are fast-forwarded with the same test shortcuts the automated playthroughs use. Because the game's teleport resets the distance counter, the recorder kept that statistic running across teleports and added the skipped walks to it. Captions are drawn over the page. The narration is macOS text-to-speech (the Samantha voice), mixed over the game sound. The recorder lives outside the repository; no game code was changed for the video.

To record it yourself instead, play the live site (https://stranded-below-zero.pages.dev) in Chrome and follow the segments below.

## 0:00 – 0:30 · Title and menu

- Title card: STRANDED: Below Zero, Hackstead: Winterfest, Winter Emergency Services.
- Say: "You make the decisions a real winter emergency asks of you. At the end, a debrief explains each one, with official sources."
- Open the **Preparedness Checklist** and scroll: every line links to its source (National Weather Service, CDC, Ready.gov, American Red Cross, National Park Service).

## 0:30 – 0:55 · Chapter 1, The Drop

- New Expedition, Begin: the helicopter flight into Caribou Fork.
- At the crate, put on the parka, hat and gloves: insulation and wind chill update. Pick up the flashlight, hatchet and compass.
- Walk toward the cabin: every expedition grows its own valley from a seed.

## 0:55 – 1:40 · Chapter 2, The Warning

- At the cabin radio: the Blizzard Warning, hours early; the pickup is cancelled; mid-call, the power dies.
- Light the stove: the field guide card explains how to keep it fed (it does the same for water, food, heat and sleep as each comes up).
- Outside in the whiteout, take firewood from the woodpile.
- Fell a dead spruce with the hatchet: the swings, the crack, the fall.
- The bunk: the night dialog weighs your preparation. Sleep until first light.

## 1:40 – 2:10 · Chapter 3, Cut Off

- Morning: the generator is dead. Dig out the intake, fit a spark plug, bring fuel from the camp, pull-start it.
- The radio: Dispatch can be heard but cannot hear you; Relay Three is down, so nobody knows you need help.
- The map: an arrow for you, a ring for your objective. Say: "There is one way home: restore Relay Tower 3, and call for rescue yourself."

## 2:10 – 2:45 · Chapter 4, The Last Signal

- Rig the rope handline at the rotten footbridge and cross the river.
- At Relay Tower 3: fuse, fuel, pull-start, breaker, channel 4, then compose the distress call (location, condition, request) and transmit.

## 2:45 – 3:05 · Chapter 5, Extraction

- After the second night, at Ridge Meadow: light the flare when the helicopter circles, then board. The helicopter lifts off.

## 3:05 – 3:50 · Survival Assessment

- Rescued, the preparedness score out of 100, scores by area, the route map.
- Open a timeline entry: the conditions, why it mattered, the better option, the real-world principle with its source.
- What you did well, what put you at risk, what to do differently; the printable checklist.
- How it was built: three.js, TypeScript and Vite; deterministic rules, no AI during play, nothing leaves the browser.
- End card: the live link, and "Practice for decisions, not a substitute for training or emergency services. In a real emergency, call your local emergency number."
