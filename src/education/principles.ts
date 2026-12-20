/**
 * Real-world winter safety principles referenced by the Decision Engine.
 * Each claim paraphrases an official page that was fetched and read on
 * 2026-12-18 (see SOURCES.md for the supporting quotes). Game mechanics are
 * simplified abstractions and are described separately in `gameNote`, so
 * players can tell the two apart.
 */

export interface Source {
  title: string;
  publisher: string;
  url: string;
}

export interface Principle {
  id: string;
  title: string;
  /** Verified, paraphrased real-world guidance. */
  claim: string;
  sources: Source[];
  /** How the simulation represents this (clearly not real guidance). */
  gameNote: string;
  /** The game scores something the sources only partly cover. */
  partial?: boolean;
}

const CDC = 'Centers for Disease Control and Prevention';
const NWS = 'National Weather Service';
const NPS = 'U.S. National Park Service';

export const SRC = {
  cdcDuring: { title: 'Safety Guidelines: During & After a Winter Storm', publisher: CDC, url: 'https://www.cdc.gov/winter-weather/safety/stay-safe-during-after-a-winter-storm-safety.html' },
  cdcPrepare: { title: 'Preparing for a Winter Storm', publisher: CDC, url: 'https://www.cdc.gov/winter-weather/safety/index.html' },
  cdcHypo: { title: 'Preventing Hypothermia', publisher: CDC, url: 'https://www.cdc.gov/winter-weather/prevention/index.html' },
  cdcFrost: { title: 'Preventing Frostbite', publisher: CDC, url: 'https://www.cdc.gov/winter-weather/prevention/preventing-frostbite.html' },
  cdcCO: { title: 'Carbon Monoxide (CO) Poisoning Basics', publisher: CDC, url: 'https://www.cdc.gov/carbon-monoxide/about/index.html' },
  nwsDuring: { title: "What To Do If You're Caught in a Winter Storm", publisher: NWS, url: 'https://www.weather.gov/safety/winter-during' },
  nwsBefore: { title: "Prepare! Don't Let a Winter Storm Take You by Surprise", publisher: NWS, url: 'https://www.weather.gov/safety/winter-before' },
  nwsWindChill: { title: 'Understanding Wind Chill', publisher: NWS, url: 'https://www.weather.gov/safety/cold-wind-chill-chart' },
  nwsAlerts: { title: 'Winter Weather Warnings, Watches and Advisories', publisher: NWS, url: 'https://www.weather.gov/safety/winter-ww' },
  nwsCold: { title: 'Understanding Cold Weather Alerts', publisher: NWS, url: 'https://www.weather.gov/safety/cold-ww' },
  nwsColdWater: { title: 'Cold Water Hazards and Safety', publisher: NWS, url: 'https://www.weather.gov/safety/coldwater' },
  nwsIce: { title: 'Ice Storms (ice safety)', publisher: NWS, url: 'https://www.weather.gov/safety/winter-ice-frost' },
  ready: { title: 'Winter Weather', publisher: 'Ready.gov (FEMA)', url: 'https://www.ready.gov/winter-weather' },
  readyKit: { title: 'Build A Kit', publisher: 'Ready.gov (FEMA)', url: 'https://www.ready.gov/kit' },
  redcross: { title: 'Winter Storm Preparedness & Blizzard Safety', publisher: 'American Red Cross', url: 'https://www.redcross.org/get-help/how-to-prepare-for-emergencies/types-of-emergencies/winter-storm.html' },
  npsPlan: { title: 'Outdoor Emergency Plan', publisher: NPS, url: 'https://www.nps.gov/articles/gtgemergencyplan.htm' },
  npsSignal: { title: 'Wilderness Camping — Haleakalā National Park', publisher: NPS, url: 'https://www.nps.gov/hale/planyourvisit/wilderness-camping.htm' },
  cdcWater: { title: 'About Water Treatment Options When Hiking, Camping, or Traveling', publisher: CDC, url: 'https://www.cdc.gov/drinking-water/prevention/water-treatment-hiking-camping-traveling.html' },
  npsHike: { title: 'Hike Smart', publisher: NPS, url: 'https://www.nps.gov/articles/hiking-safety.htm' },
  npsWhistle: { title: 'Safety — Big Cypress National Preserve', publisher: NPS, url: 'https://home.nps.gov/bicy/planyourvisit/safety.htm' },
  armySurvival: { title: 'FM 21-76 Survival (1992), ch. 1, 7, 8 and 15 (reprint hosted by San José State University)', publisher: 'U.S. Department of the Army', url: 'https://www.sjsu.edu/people/michelle.hager/docs/fm_21-76_us_army_survival_manual_2006.pdf' },
  adfgHares: { title: 'Hares (Wildlife Notebook Series)', publisher: 'Alaska Department of Fish and Game', url: 'https://adfg.alaska.gov/static/education/wns/hares.pdf' },
  adfgBearCountry: { title: 'Living with Bears: Safety in Bear Country', publisher: 'Alaska Department of Fish and Game', url: 'https://www.adfg.alaska.gov/?adfg=livingwithbears.bearcountry' },
  npsBears: { title: 'Staying Safe Around Bears', publisher: NPS, url: 'https://www.nps.gov/subjects/bears/safety.htm' },
  usfwsBrownBear: { title: 'Brown Bear (Ursus arctos horribilis)', publisher: 'U.S. Fish and Wildlife Service', url: 'https://fws.gov/species/brown-bear-ursus-arctos-horribilis' },
  adfgShot: { title: 'Shot Placement', publisher: 'Alaska Department of Fish and Game', url: 'https://www.adfg.alaska.gov/index.cfm?adfg=hunting.shot' },
  adfgFirearms: { title: 'Firearms and Ammunition', publisher: 'Alaska Department of Fish and Game', url: 'https://www.adfg.alaska.gov/index.cfm?adfg=hunting.firearms' },
  adfgMaintenance: { title: 'Firearm Maintenance', publisher: 'Alaska Department of Fish and Game', url: 'https://www.adfg.alaska.gov/index.cfm?adfg=hunting.maintenance' },
  adfgHunterEd: { title: 'Hunter Education Online Teaching Guide', publisher: 'Alaska Department of Fish and Game', url: 'https://www.adfg.alaska.gov/static/education/hunter/instructor/pdfs/mz_online_teaching_guide.pdf' },
  adfgDiseases: { title: 'Common Wildlife Diseases and Parasites', publisher: 'Alaska Department of Fish and Game', url: 'https://adfg.alaska.gov/static/species/nonnative/pets/pdfs/common_wildlife_diseases_parasites.pdf' },
  adfgAggressiveMoose: { title: 'What to Do About Aggressive Moose', publisher: 'Alaska Department of Fish and Game', url: 'https://www.adfg.alaska.gov/index.cfm?adfg=livewith.aggressivemoose' },
  adfgMooseSafety: { title: 'Staying Safe in Moose Country', publisher: 'Alaska Department of Fish and Game', url: 'https://www.adfg.alaska.gov/static/species/speciesinfo/moose/pdfs/staying-safe-in-moose-country-rack-card.pdf' },
  usfsHood: { title: 'Mt. Hood National Forest — Safety and Outdoor Ethics', publisher: 'USDA Forest Service', url: 'https://www.fs.usda.gov/r06/mthood/safety-ethics' },
} satisfies Record<string, Source>;

export const PRINCIPLES: Record<string, Principle> = {
  'dress-layers': {
    id: 'dress-layers',
    title: 'Dress in layers, cover head and hands',
    claim: 'Wear a hat, a scarf or knit mask, mittens (they are warmer than gloves), a water-resistant coat and boots, and several layers of loose clothing. Take a layer off when you start to feel too warm, because sweating makes you lose heat.',
    sources: [SRC.cdcDuring, SRC.redcross],
    gameNote: 'Each clothing item adds a fixed insulation value in the game. Real insulation depends on fabric, fit and condition.',
  },
  'stay-dry': {
    id: 'stay-dry',
    title: 'Stay dry',
    claim: 'Wet clothing chills the body quickly. Change out of wet clothes, and avoid sweating, which can lead to a chill and hypothermia.',
    sources: [SRC.cdcDuring, SRC.nwsDuring],
    gameNote: 'Wetness cuts the insulation of your clothing in the survival model. A dry spare layer resets it.',
  },
  'wind-chill': {
    id: 'wind-chill',
    title: 'Wind chill: wind makes cold more dangerous',
    claim: 'Wind chill is how cold people feel outside. As the wind increases it draws heat from the body and drives skin temperature down, and at low wind chill values exposed skin can freeze in 30 minutes or less.',
    sources: [SRC.nwsWindChill],
    gameNote: 'The HUD shows wind chill calculated with the National Weather Service formula from the game\'s simulated temperature and wind.',
  },
  hypothermia: {
    id: 'hypothermia',
    title: 'Recognize and respond to hypothermia',
    claim: 'Warning signs include shivering, exhaustion, confusion, fumbling hands, memory loss, slurred speech and drowsiness. Get to a warm place, remove wet clothing, warm the center of the body first (chest, neck, head and groin), give warm non-alcoholic drinks only if the person is conscious, and get medical care.',
    sources: [SRC.cdcHypo, SRC.ready],
    gameNote: '"Body heat" is a simplified gameplay value. The game does not model core temperature or predict real symptoms.',
  },
  frostbite: {
    id: 'frostbite',
    title: 'Prevent and respond to frostbite',
    claim: 'Redness or pain can be the first sign, then white or grayish-yellow, firm or waxy, numb skin. Get to a warm place and rewarm with warm (not hot) water or body heat. Do not rub or massage the area, and do not use a heating pad, stove or fireplace, because numb skin burns easily.',
    sources: [SRC.cdcFrost, SRC.ready],
    gameNote: 'Frostbite risk in the game rises with wind chill, a missing hat and bare hands; mittens protect better than gloves. It is a simple meter, not a medical prediction.',
  },
  'carbon-monoxide': {
    id: 'carbon-monoxide',
    title: 'Carbon monoxide: never burn fuel indoors',
    claim: 'Never use generators, grills, camp stoves or similar devices inside a home or other enclosed space, even with doors and windows open. CO poisoning causes headache, dizziness, weakness, upset stomach, vomiting and confusion, and people who are asleep can die before they notice symptoms. If you feel sick, dizzy or weak, get to fresh air right away.',
    sources: [SRC.cdcCO, SRC.cdcDuring, SRC.ready, SRC.redcross],
    gameNote: 'The cabin\'s wood stove has a chimney flue. The portable camp stove does not, so using it indoors is scored as dangerous. Symptoms in the game are simplified.',
  },
  'melt-snow': {
    id: 'melt-snow',
    title: 'Melt snow before drinking it',
    claim: 'Eating unmelted snow lowers your body temperature. Melt it first, and drink plenty of water and non-caffeinated, non-alcoholic fluids to avoid dehydration.',
    sources: [SRC.nwsDuring, SRC.cdcPrepare],
    gameNote: 'Melting snow on the stove takes time. Eating snow in the game costs body heat.',
  },
  'stay-put': {
    id: 'stay-put',
    title: 'In a storm, stay put in shelter',
    claim: 'If you are stranded, staying with your shelter or vehicle is often the safest choice. Leaving it, you can become disoriented quickly in wind-driven snow and cold. Move only if there is an immediate threat to life or help is close and visible.',
    sources: [SRC.nwsDuring, SRC.cdcDuring, SRC.npsPlan, SRC.redcross],
    gameNote: 'The scenario puts you in a station cabin rather than a car. The sources\' vehicle advice is applied to the cabin in the same spirit.',
    partial: true,
  },
  overexertion: {
    id: 'overexertion',
    title: 'Avoid overexertion in the cold',
    claim: 'Cold weather puts extra strain on the heart. Avoid overexertion such as shoveling heavy snow or walking in deep snow, and try not to sweat or become too tired.',
    sources: [SRC.cdcDuring, SRC.nwsDuring, SRC.ready],
    gameNote: 'Deep snow off the trail drains stamina and energy faster in the game. Sprinting in the cold makes you sweat, which raises wetness.',
  },
  'food-fluids': {
    id: 'food-fluids',
    title: 'Eat and drink to stay warm',
    claim: 'Food gives the body energy to produce its own heat. Eat well-balanced meals, drink warm sweet drinks or broth, and avoid alcohol and caffeine, which cause your body to lose heat faster.',
    sources: [SRC.cdcDuring, SRC.nwsDuring],
    gameNote: 'Energy and hydration are simplified gameplay values. Low energy makes you lose heat faster.',
  },
  'winter-kit': {
    id: 'winter-kit',
    title: 'Carry a winter emergency kit',
    claim: 'Keep supplies for winter emergencies: warm clothes, blankets, water and non-perishable food, a flashlight with batteries, a first aid kit, a battery radio, and a way to melt snow for water. Ready.gov recommends a whistle to signal for help.',
    sources: [SRC.readyKit, SRC.cdcPrepare, SRC.nwsBefore],
    gameNote: 'The supply crate holds a simplified version of a winter kit. See the preparedness checklist for the full lists.',
  },
  'trip-plan': {
    id: 'trip-plan',
    title: 'Tell someone your plans and watch the forecast',
    claim: 'Let someone know where you are going, your route and when you expect to arrive, and ask them to notify authorities if you are late. Check the forecast and do not ignore winter storm watches and warnings.',
    sources: [SRC.nwsDuring, SRC.cdcDuring, SRC.nwsAlerts],
    gameNote: 'In the scenario, the station knows your plan. That is why a rescue is possible at all.',
  },
  'winter-alerts': {
    id: 'winter-alerts',
    title: 'Know the winter alerts',
    claim: 'A Winter Storm Watch means conditions are favorable for a significant winter storm. A Winter Storm Warning is issued for a significant winter weather event such as heavy snow or ice. A blizzard means strong winds (35 mph or more) and blowing or falling snow that cuts visibility below a quarter mile for 3 hours or longer. Extreme Cold Warnings are issued for dangerously cold temperatures or wind chill.',
    sources: [SRC.nwsAlerts, SRC.nwsCold],
    gameNote: 'The game\'s storm is scripted. Its blizzard stage is drawn to match the NWS description: strong wind and visibility under a quarter mile.',
  },
  signaling: {
    id: 'signaling',
    title: 'Make yourself easy to find',
    claim: 'Any signal done three times in a row is a universal distress call. Bright colors and reflective materials attract attention, and three blasts on a whistle is a well-recognized distress call.',
    sources: [SRC.npsSignal, SRC.npsWhistle, SRC.npsPlan],
    gameNote: 'Pressing the flashlight key three times in quick succession counts as a light signal.',
  },
  'cold-water': {
    id: 'cold-water',
    title: 'Stay out of cold water and off thin ice',
    claim: 'Falling into cold water can trigger involuntary gasping and rapid breathing that can lead to drowning. Stay off ice less than 2 inches thick; walking needs 4 inches or more.',
    sources: [SRC.nwsColdWater, SRC.nwsIce],
    gameNote: 'The river is open water in the game. Wading soaks you, and wet clothing loses most of its insulation.',
  },
  'water-treatment': {
    id: 'water-treatment',
    title: 'Treat water from natural sources',
    claim: 'Untreated water can make you sick even when it looks clean. Boiling at a rolling boil for 1 minute is the most reliable method.',
    sources: [SRC.cdcWater],
    gameNote: 'Purification tablets always work in the game, which real chemical treatment does not. Melted snow from the stove counts as boiled.',
  },
  'stop-lost': {
    id: 'stop-lost',
    title: 'If you might be lost: S.T.O.P.',
    claim: 'If you may be lost, follow STOP (Stop, Think, Observe, Plan), and stay put unless you are very confident of the route.',
    sources: [SRC.usfsHood],
    gameNote: 'The game notices when you stay far from any trail for a while, and whether you checked your map or compass.',
  },
  'emergency-communication': {
    id: 'emergency-communication',
    title: 'Plan how you will call for help',
    claim: 'Do not rely on a cell phone, because there may be no coverage. Leave your trip plan with a trusted contact who is not going with you.',
    sources: [SRC.npsHike, SRC.npsPlan],
    gameNote: 'The relay tower and its radio procedure are fictional. The message checklist the game scores (exact location, accurate condition, clear request) is the game\'s own rule and is flagged for expert review; it is not cited to a source.',
    partial: true,
  },
  'fire-cold': {
    id: 'fire-cold',
    title: 'In the cold, fire comes first',
    claim: 'In a cold environment a fire comes first: it warms you and melts snow or ice for water. A fire needs tinder, kindling and fuel. On snow, lay green logs side by side, with another layer across them, as a dry base so the fire does not sink.',
    sources: [SRC.armySurvival],
    gameNote: 'Burn times, the heat you feel at a given distance, and how fast a fire without a base dies are game values. The game does not model fire safety around trees or tents.',
  },
  snares: {
    id: 'snares',
    title: 'Set snares where animals travel, and cook the meat',
    claim: 'Place snares where there is proof animals pass, such as runs and trails. Snowshoe hares travel on well-established runways worn deep into the snow. Hare meat should be cooked thoroughly. People can live several weeks without food, so food comes after fire and shelter.',
    sources: [SRC.armySurvival, SRC.adfgHares],
    gameNote: 'Catch odds and timing are game values. The game does not teach how to make a snare, and it does not cover hunting or trapping rules.',
    partial: true,
  },
  'moose-space': {
    id: 'moose-space',
    title: 'Give moose lots of space',
    claim: 'Moose defend their space, especially in winter when snow is deep and food is scarce. You are too close if a moose stops what it is doing, puts its ears back, licks its lips or raises the hair on its hump. A moose walking toward you is a warning. Most charges are bluffs, but do not wait to find out: unlike with bears, run, and get behind something solid such as a tree. A moose will not chase you far, and you can get round a tree faster than it can. If it knocks you down, curl up, protect your head with your hands and hold still; do not get up until it has moved a safe distance away, or it may attack again.',
    sources: [SRC.adfgMooseSafety, SRC.adfgAggressiveMoose],
    gameNote: 'In the game, crouching and keeping still stands in for curling up. When the moose charges, how often a charge is a bluff, how far it chases, the injuries and what counts as a safe distance are game values.',
  },
  'bear-safety': {
    id: 'bear-safety',
    title: 'Meeting a bear: do not run',
    claim: 'Bears can be active in any month, and a bear disturbed in its winter den may leave it. If you meet one, face it, stand your ground and talk to it calmly, then back away slowly; if it follows, stop and hold your ground. Do not run: you cannot outrun a bear, and like a dog it chases what flees. A bear may bluff charge, coming within a few feet before it turns away. If a brown or grizzly bear makes contact, play dead: lie flat on your stomach, hands clasped behind your neck, legs spread, and stay still until it leaves; if you move and it sees or hears you, it may come back. If the attack goes on, fight back hard.',
    sources: [SRC.adfgBearCountry, SRC.npsBears, SRC.usfwsBrownBear],
    gameNote: 'In the game, crouching and keeping still stands in for playing dead, and E (or left click) for fighting back. When the bear notices you, follows, bluffs, charges or leaves, when an attack counts as prolonged, and the injuries, are game values.',
  },
  'hunting-ethics': {
    id: 'hunting-ethics',
    title: 'Firearm safety, shot placement and game meat',
    claim: 'Treat every firearm as loaded, keep the muzzle pointed in a safe direction, keep your finger off the trigger until ready to shoot, and be sure of your target and what is beyond it; never shoot at a movement or a sound. Aim just behind the near front shoulder, for the heart and lungs. Most hunters should not shoot big game farther than 200 yards. In extreme cold, oil in a rifle can stop it firing, and a rifle brought into a warm cabin collects condensation. Never eat game raw: cook it thoroughly (bear meat to at least 160 °F).',
    sources: [SRC.adfgHunterEd, SRC.adfgShot, SRC.adfgFirearms, SRC.adfgMaintenance, SRC.adfgDiseases],
    gameNote: 'Rifle sway, damage and how far a hit animal runs are game values. The game does not teach hunting regulations; outside an emergency, hunting in Alaska needs a license and follows seasons and bag limits.',
    partial: true,
  },
};

export const DISCLAIMER =
  'STRANDED: Below Zero is a simulation for practicing decision-making. It does not replace first-aid training, professional instruction or emergency services. Survival values are simplified game mechanics, not medical predictions. In a real emergency, call your local emergency number.';
