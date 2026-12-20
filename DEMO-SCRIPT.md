# Demo Script (about 4 minutes)

A walkthrough for the recorded demo of STRANDED: Below Zero. Aim for **3:30 to 4:30**: Hackstead asks for a 3–5 minute video, so keep it clear of both limits. Record the live site (https://stranded-below-zero.pages.dev) in Chrome at 1440×900 or larger. Use a fresh browser profile so the first-run graphics detection and empty checklist are visible, or clear `localStorage` keys starting with `bz.`.

Tip: a full run is much longer than the video, so record the segments separately and cut between them. Upload the finished video to YouTube (public or unlisted) and paste that link into Devpost.

## 0:00 – 0:20 · Menu (say what it is in one sentence)

- Say: "STRANDED: Below Zero is a winter emergency survival simulator: you make the decisions a real winter emergency asks of you, and a debrief explains each one with official sources."

- Show the live view behind the menu, from the ridge across the snowbound valley to the mountain ranges: STRANDED with BELOW ZERO underneath.
- Click **Preparedness Checklist**. Point out the sections (home, car, before going out, if stranded, warning signs), the source link under every line, ticks saved only in this browser, and **Print checklist**. Click the button again to close the panel.
- Say: "Every real-world line links to the CDC, the National Weather Service, Ready.gov, the Red Cross or the Park Service."

## 0:20 – 0:50 · The Drop

- Start a **New Expedition** (the name is filled in; Begin cuts straight to the helicopter). Skip the intro flight with Space after a few seconds.
- At the crate, put on the parka, hat and gloves (the fingers close around the flashlight). Point at the top right: the temperature, the **wind chill** (NWS formula) and **insulation** rising as each layer goes on.
- Look around the landing zone: open snow, black spruce, the ranges, and a sun only a few degrees above the horizon. Walk toward the cabin. Breath fogs in front of you, the sky clouds over and the first snow starts.

## 0:50 – 1:40 · The Warning

- At the cabin, light the stove. The station radio comes alive with an emergency broadcast: a Blizzard Warning, the storm hours early. Dispatch cancels the pickup, and mid-sentence the light and the radio die.
- Step outside to the woodpile. The blizzard is arriving: visibility collapses, the wind howls and snow streaks past. Take firewood.
- (Cut) Fell a dead spruce with the hatchet: the swings, the crack, the tree coming down into the snow. Firewood is the difference between a warm night and a deadly one.
- Back inside, melt snow on the stove (a decision is recorded).
- Optional: select the camp stove on the hotbar and press its key again to **Melt snow** indoors. A warning dialog explains that the stove has no chimney. Pick **Take it outside first**.
- Use the bunk in the corner. The dialog weighs your preparation against the night ahead. Sleep until first light.

## 1:40 – 2:30 · Cut Off

- Wake at 09:10 in the dark. Behind the cabin, the generator is dead: dig the snow out of its intake, fit a new spark plug from the equipment shed, carry a fuel can back from the abandoned research camp, refuel and pull-start it. The cabin light comes back.
- Use the radio. Dispatch can be heard but cannot hear you: Relay Three is down. They say the front has stalled over the pass: the first welfare flight cannot reach the landing clearing until day 4.
- The game asks you to **choose your way out**: fix the relay and call for rescue, dig in until the day-4 flight, or repair the snowmachine and ride out. Pick the relay.
- Press M: the map shows where you are and circles where your objective sends you. Pause → **Objective** shows the whole road home and lets you change plan.
- Say: "Each way out is a real winter decision: call for help, shelter in place, or self-rescue, and the assessment rates them differently."

## 2:30 – 3:15 · The Last Signal and Extraction

- (Cut) Rig the rope handline on the footbridge, restore Relay Tower 3, and compose the distress call.
- (Cut) At Ridge Meadow, light the flare when the helicopter circles. It is the same pilot who dropped you off. Board.
- Optional (Self-Rescue): at the abandoned research camp, the station's old snowmachine needs a spark plug and fuel. Ride it down the Winter Trail. Point at the wind chill: riding makes its own wind.

## 3:15 – 4:00 · Survival Assessment

- **Preparedness score / 100**, scores by area, the route map with decision markers.
- Open one timeline entry: the conditions at that moment, why it mattered, the better option, any consequences, the real-world principle with its source link, and the separate "In this simulation" note.
- Scroll to **What you did well / What put you at risk / What to do differently**, then to the checklist, where lines related to your risky decisions are highlighted.
- Say briefly how it was built: three.js, TypeScript and Vite, procedural world and Blender-scripted models, deterministic rules (no AI at runtime), sources for every real-world line.
- Close with the disclaimer: "This is practice for decisions, not a substitute for training or emergency services."

## Optional failure clip (20 s)

On a new run, light the camp stove inside the cabin and choose **Leave the camp stove burning** at bedtime. The run ends as **Lost**, and the assessment explains carbon monoxide with the CDC source. Use this to show that the assessment works for failures too.
