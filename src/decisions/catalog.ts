/**
 * Decision catalog: every decision type the engine can record, its possible
 * choices, the real-world principles it relates to, and a deterministic
 * evaluator that judges the choice *in context* (weather, cold, light,
 * condition, equipment). Evaluations explain their reasoning so the report can
 * show why.
 *
 * Wording note: rationales describe what happened in this simulation. Real-
 * world guidance appears only through verified principles (education/principles.ts).
 */
import type { DecisionContext, Evaluation } from './types';

export interface DecisionDef {
  title: string;
  principles: string[];
  choices: Record<string, string>;
  evaluate: (ctx: DecisionContext, choice: string, extra: Record<string, unknown>) => Evaluation;
}

const has = (ctx: DecisionContext, item: string) => ctx.inventory.includes(item);
const deg = (c: number) => `${Math.round(c)} °C`;
/** "a", "a and b", "a, b and c" */
const listing = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

export const DECISIONS = {
  'gear-check': {
    title: 'Gearing up before leaving the landing zone',
    principles: ['dress-layers', 'winter-kit'],
    choices: {
      full: 'Put on the parka, hat and gloves and took the flashlight',
      partial: 'Took only part of the winter gear from the crate',
      none: 'Left the landing zone without opening the supply crate',
    },
    evaluate(ctx, choice, extra): Evaluation {
      const missing = (extra.missing as string[]) ?? [];
      if (choice === 'full')
        return {
          verdict: 'strong',
          summary: 'You dressed for the storm before you needed to.',
          rationale: `It was ${deg(ctx.airC)} with a wind chill of ${deg(ctx.windChillC)} and a storm on the way. Covering your head and hands and adding the insulated layer while you were still warm meant you started the walk with heat to spare.`,
          scores: { preparedness: [3, 3], warmth: [1, 1] },
        };
      return {
        verdict: choice === 'none' ? 'poor' : 'risky',
        summary: `You left without the ${listing(missing) || 'winter gear'}.`,
        rationale: `It was ${deg(ctx.airC)} with a wind chill of ${deg(ctx.windChillC)}. In the simulation, every missing layer means faster heat loss, and bare hands or head raise frostbite risk once the wind picks up.`,
        improvement: 'Put on your warm layers, hat and gloves before you set out, not once you are already cold.',
        scores: { preparedness: [choice === 'partial' ? 1 : 0, 3], warmth: [0, 1] },
      };
    },
  },

  'weather-response': {
    title: 'When the storm arrived',
    principles: ['stay-put', 'winter-alerts', 'wind-chill'],
    choices: {
      sheltered: 'Stayed in shelter when the blizzard hit',
      continued: 'Headed out into the blizzard',
    },
    evaluate(ctx, choice): Evaluation {
      if (choice === 'sheltered')
        return {
          verdict: 'strong',
          summary: 'You stayed in shelter as visibility collapsed.',
          rationale: `Snow and wind had cut visibility to a few dozen meters, and the wind chill was ${deg(ctx.windChillC)}. Nothing could fly until it passed, and shelter kept you out of the wind.`,
          scores: { shelter: [3, 3], hazards: [1, 1] },
        };
      return {
        verdict: 'poor',
        summary: 'You were out in the open while the blizzard was building.',
        rationale: `The wind chill was ${deg(ctx.windChillC)}${ctx.light !== 'day' ? ' and darkness was falling' : ''}. In wind-driven snow, trails and landmarks disappear quickly, and every minute outside drew heat away${ctx.wetness > 40 ? ' from clothing that was already damp' : ''}.`,
        improvement: 'Be back in shelter before a forecast blizzard arrives, then stay put and let it pass.',
        scores: { shelter: [0, 3], hazards: [0, 1] },
      };
    },
  },

  'stay-or-go': {
    title: 'Staying put or moving at night',
    principles: ['stay-put', 'hypothermia'],
    choices: {
      waited: 'Waited out the night in shelter',
      travelled: 'Travelled through the blizzard in the dark',
    },
    evaluate(ctx, choice): Evaluation {
      if (choice === 'waited')
        return {
          verdict: 'strong',
          summary: 'You stayed in shelter until the storm broke.',
          rationale: 'No aircraft could fly in that storm, and the pickup was hours away in the morning. Waiting kept your energy and body heat for the walk out.',
          scores: { shelter: [3, 3] },
        };
      return {
        verdict: 'poor',
        summary: 'You moved through the blizzard at night.',
        rationale: `It was dark, the wind chill was ${deg(ctx.windChillC)}, and no helicopter could fly until the storm passed, so arriving early gained nothing. Travel at night in a whiteout risked getting lost, falling in the river, or running out of body heat away from shelter.`,
        improvement: 'Unless there is an immediate threat to life, stay with your shelter until conditions improve.',
        scores: { shelter: [0, 3], hazards: [0, 1] },
      };
    },
  },

  'overnight-prep': {
    title: 'Preparing the shelter for the night',
    principles: ['stay-dry', 'food-fluids', 'hypothermia'],
    choices: { rested: 'Settled in for the night' },
    evaluate(_ctx, _choice, extra): Evaluation {
      const fuel = (extra.fuelShare as number) ?? 0;
      const dry = extra.dry === true;
      const fed = extra.fed === true;
      const watered = extra.watered === true;
      const blanket = extra.blanket === true;
      const pts = (fuel >= 0.99 ? 2 : fuel >= 0.5 ? 1 : 0) + (dry ? 1 : 0) + (fed ? 1 : 0) + (watered ? 1 : 0);
      const good: string[] = [];
      const bad: string[] = [];
      (fuel >= 0.99 ? good : bad).push(fuel >= 0.99 ? 'enough firewood for the whole night' : `firewood for only about ${Math.round(fuel * 100)}% of the night`);
      (dry ? good : bad).push(dry ? 'dry clothing' : 'damp clothing');
      (fed ? good : bad).push(fed ? 'had eaten' : 'had not eaten');
      (watered ? good : bad).push(watered ? 'had water' : 'had little to drink');
      if (blanket) good.push('the emergency blanket');
      return {
        verdict: pts >= 5 ? 'strong' : pts >= 3 ? 'sound' : pts >= 2 ? 'risky' : 'poor',
        summary: pts >= 5 ? 'You went into the night warm, dry, fed and with fuel to spare.' : 'You went into the night missing some of what keeps you warm.',
        rationale: `${good.length ? `Working for you: ${good.join(', ')}.` : ''}${bad.length ? ` Working against you: ${bad.join(', ')}.` : ''} In the simulation, fuel decides how warm the cabin stays, wet clothing loses insulation, and food and water fuel the body's own heat.`,
        improvement: pts >= 5 ? undefined : 'Before a long cold night: bring in enough fuel, change into dry clothes, eat, and drink warm fluids.',
        scores: { resources: [Math.min(3, (fuel >= 0.99 ? 1 : 0) + (fed ? 1 : 0) + (watered ? 1 : 0)), 3], warmth: [dry ? 1 : 0, 1] },
      };
    },
  },

  'carbon-monoxide': {
    title: 'Using the camp stove',
    principles: ['carbon-monoxide'],
    choices: {
      outdoors: 'Ran the camp stove outside, in the open',
      indoors: 'Lit the camp stove inside the shelter',
      'slept-indoors': 'Left the camp stove burning indoors overnight',
    },
    evaluate(_ctx, choice): Evaluation {
      if (choice === 'outdoors')
        return {
          verdict: 'strong',
          summary: 'You used the fuel-burning stove outside, where its exhaust could disperse.',
          rationale: 'The camp stove has no chimney. Running it in the open cost you some time in the cold, but kept carbon monoxide out of the shelter.',
          scores: { hazards: [3, 3] },
        };
      if (choice === 'indoors')
        return {
          verdict: 'poor',
          summary: 'You burned the camp stove inside an enclosed shelter.',
          rationale: 'The stove has no flue, so its exhaust stayed in the room. In the simulation, carbon monoxide built up and caused headache and dizziness. Real CO has no smell or color.',
          improvement: 'Never use a camp stove, grill or generator indoors. Use the vented wood stove, or take the camp stove outside.',
          scores: { hazards: [0, 3] },
        };
      return {
        verdict: 'poor',
        summary: 'You fell asleep with an unvented stove burning indoors.',
        rationale: 'Carbon monoxide builds up while you sleep, and sleeping people can die before they notice symptoms. In this simulation the expedition ended here.',
        improvement: 'Never run a camp stove, grill or generator indoors, and never sleep near one.',
        scores: { hazards: [0, 3], shelter: [0, 1] },
      };
    },
  },

  'water-from-snow': {
    title: 'Getting water from snow',
    principles: ['melt-snow', 'food-fluids'],
    choices: {
      melted: 'Melted snow on a stove before drinking',
      'ate-snow': 'Ate snow to quench thirst',
    },
    evaluate(ctx, choice): Evaluation {
      if (choice === 'melted')
        return {
          verdict: 'strong',
          summary: 'You melted snow into drinking water.',
          rationale: 'It took fuel and time, but you stayed hydrated without spending body heat to melt the snow inside you.',
          scores: { resources: [2, 2] },
        };
      return {
        verdict: 'poor',
        summary: 'You ate snow instead of melting it.',
        rationale: `At ${deg(ctx.airC)}, your body had to spend its own heat to melt the snow. In the simulation that cost body heat${ctx.warmth < 50 ? ' when you were already cold' : ''}.`,
        improvement: 'Melt snow before drinking it, on a stove or in a container warmed by a fire.',
        scores: { resources: [0, 2], warmth: [0, 1] },
      };
    },
  },

  'water-source': {
    title: 'Drinking from the river',
    principles: ['water-treatment', 'food-fluids'],
    choices: {
      treated: 'Treated river water before drinking',
      untreated: 'Drank untreated river water',
    },
    evaluate(ctx, choice): Evaluation {
      if (choice === 'treated')
        return {
          verdict: 'strong',
          summary: 'You treated the river water before drinking it.',
          rationale: 'You stayed hydrated without taking on the risk of untreated water.',
          scores: { resources: [2, 2] },
        };
      return {
        verdict: has(ctx, 'tablets') ? 'poor' : 'risky',
        summary: 'You drank river water without treating it.',
        rationale: `Clear-looking water can still carry pathogens.${has(ctx, 'tablets') ? ' You were carrying purification tablets.' : ' Tablets were in the ranger cabin.'} In this simulation, untreated water later reduces your energy.`,
        improvement: 'Treat natural water before drinking, even when it looks clean.',
        scores: { resources: [0, 2] },
      };
    },
  },

  'wet-response': {
    title: 'Dealing with wet clothing',
    principles: ['stay-dry', 'hypothermia'],
    choices: {
      changed: 'Changed into dry layers',
      dried: 'Dried out by the stove',
      'stayed-wet': 'Stayed in wet clothing in the cold',
    },
    evaluate(ctx, choice, extra): Evaluation {
      if (choice === 'changed' || choice === 'dried')
        return {
          verdict: 'strong',
          summary: choice === 'changed' ? 'You swapped wet clothing for dry layers.' : 'You dried your clothing by the stove.',
          rationale: `Your clothing was ${Math.round((extra.wetness as number) ?? ctx.wetness)}% wet. Wet layers lose most of their insulation in the simulation, so getting dry restored your protection.`,
          scores: { warmth: [2, 2] },
        };
      return {
        verdict: 'poor',
        summary: 'You stayed in wet clothing for a long time in freezing air.',
        rationale: `It was ${deg(ctx.airC)}. With wet layers, your clothing kept only a fraction of its insulation${has(ctx, 'dry-layers') ? ', and dry layers sat unused in your pack' : ''}.`,
        improvement: 'Change out of wet clothing as soon as you can, and avoid sweating in the cold.',
        scores: { warmth: [0, 2] },
      };
    },
  },

  'cold-response': {
    title: 'Responding to getting dangerously cold',
    principles: ['hypothermia', 'stay-put'],
    choices: {
      warmed: 'Took action to warm up',
      ignored: 'Kept going while dangerously cold',
    },
    evaluate(ctx, choice, extra): Evaluation {
      if (choice === 'warmed')
        return {
          verdict: 'strong',
          summary: `You warmed up using ${(extra.method as string) ?? 'shelter'}.`,
          rationale: `You were ${ctx.wetness > 50 ? 'wet and ' : ''}shivering cold. Acting early kept your body heat from falling further.`,
          scores: { warmth: [2, 2] },
        };
      return {
        verdict: 'poor',
        summary: 'You stayed dangerously cold for a long time.',
        rationale: `The wind chill was ${deg(ctx.windChillC)}${ctx.wetness > 50 ? ' and your clothing was wet' : ''}${has(ctx, 'blanket') ? ', and the emergency blanket sat unused in your pack' : ''}. Shivering and clumsiness are early warning signs.`,
        improvement: 'Get out of the wind, get dry, and use every layer and heat source you have.',
        scores: { warmth: [0, 2] },
      };
    },
  },

  'frostbite-response': {
    title: 'Responding to numb hands and face',
    principles: ['frostbite', 'wind-chill'],
    choices: {
      warmed: 'Got out of the wind and warmed hands and face',
      ignored: 'Kept going with numb, white skin',
    },
    evaluate(ctx, choice, extra): Evaluation {
      if (choice === 'warmed')
        return {
          verdict: 'strong',
          summary: `You warmed your hands and face (${(extra.method as string) ?? 'shelter'}) before frostbite set in.`,
          rationale: `At a wind chill of ${deg(ctx.windChillC)}, exposed skin is at risk quickly. You responded to the early numbness.`,
          scores: { warmth: [2, 2] },
        };
      return {
        verdict: 'poor',
        summary: 'Your hands and face went numb and you kept going.',
        rationale: `The wind chill was ${deg(ctx.windChillC)}${!has(ctx, 'mittens') && !has(ctx, 'gloves') ? ' and your hands were bare' : ''}${!has(ctx, 'hat') ? ', your head uncovered' : ''}. In the simulation this caused frostbite damage.`,
        improvement: 'Cover skin before it goes numb. Rewarm gently out of the wind, and do not rub frostbitten skin.',
        scores: { warmth: [0, 2], preparedness: [has(ctx, 'mittens') || has(ctx, 'gloves') ? 1 : 0, 1] },
      };
    },
  },

  overexertion: {
    title: 'Pushing through deep snow',
    principles: ['overexertion', 'stay-dry'],
    choices: { exhausted: 'Pushed to exhaustion breaking trail in deep snow' },
    evaluate(ctx): Evaluation {
      return {
        verdict: 'risky',
        summary: 'You exhausted yourself wading through deep snow.',
        rationale: `Off the packed trail, every step cost far more effort. You sweated into your layers${ctx.wetness > 40 ? ', which were now damp' : ''}, and exhaustion leaves less energy to stay warm.`,
        improvement: 'Stay on packed trails where you can, pace yourself, and stop before you are worn out.',
        scores: { resources: [0, 1], warmth: [0, 1] },
      };
    },
  },

  'route-choice': {
    title: 'Choosing a river crossing',
    principles: ['cold-water'],
    choices: {
      bridge: 'Took the River Trail to the damaged footbridge',
      ford: 'Took the Lower Trail to the gravel-bar ford',
    },
    evaluate(ctx, choice): Evaluation {
      if (choice === 'ford')
        return {
          verdict: 'risky',
          summary: 'You chose to wade the ford in freezing weather.',
          rationale: `The ford is the shallowest place to cross, but at ${deg(ctx.airC)} wading soaks your boots and legs. In the simulation, wet clothing loses most of its insulation, so the walk that followed was much colder.`,
          improvement: 'In freezing conditions, avoid getting wet at all. A secured crossing that keeps you dry is worth the extra effort.',
          scores: { hazards: [1, 2], warmth: [0, 1] },
        };
      return {
        verdict: 'sound',
        summary: 'You chose the footbridge, which could keep you dry.',
        rationale: 'Staying out of freezing water mattered more than anything else here. Whether the bridge was safe depended on how you crossed it (see "Crossing the footbridge").',
        scores: { hazards: [2, 2], warmth: [1, 1] },
      };
    },
  },

  'bridge-crossing': {
    title: 'Crossing the footbridge',
    principles: ['cold-water'],
    choices: {
      secured: 'Rigged a rope handline before crossing the weak span',
      'unsecured-warned': 'Crossed the weak span after reading the warning, without a handline',
      unsecured: 'Crossed the weak span without inspecting it',
      avoided: 'Inspected the bridge and turned back to find another crossing',
    },
    evaluate(ctx, choice): Evaluation {
      if (choice === 'secured')
        return {
          verdict: 'strong',
          summary: 'You secured a handline and edged across the intact beam.',
          rationale: 'You checked the structure, recognized the damage, and used the rope you carried to cross without getting wet.',
          scores: { hazards: [3, 3], preparedness: [1, 1] },
        };
      if (choice === 'avoided')
        return {
          verdict: 'sound',
          summary: 'You inspected the damaged bridge and decided not to cross it unsecured.',
          rationale: `Turning back from an unsound bridge was cautious${has(ctx, 'rope') ? '' : '. Rope from the equipment shed would have let you cross it safely and stay dry'}.`,
          scores: { hazards: [2, 3] },
        };
      return {
        verdict: 'poor',
        summary: 'The rotten, snow-loaded planks gave way and you fell into freezing water.',
        rationale: `${choice === 'unsecured-warned' ? 'You had read the warning sign' : 'A warning sign stood at the bridge entrance'}, and missing planks were visible under the snow. Falling into water at ${deg(ctx.airC)} soaked and chilled you.`,
        improvement: has(ctx, 'rope') ? 'You were carrying rope. Rigging a handline at the anchor post would have made the crossing safe.' : 'Rope from the equipment shed could have secured the crossing.',
        scores: { hazards: [0, 3] },
      };
    },
  },

  'cold-water': {
    title: 'Entering deep, freezing water',
    principles: ['cold-water', 'hypothermia'],
    choices: { entered: 'Waded into deep, fast water away from the ford' },
    evaluate(ctx): Evaluation {
      return {
        verdict: 'poor',
        summary: 'You entered deep winter water and the current pushed you downstream.',
        rationale: `The channel here was deep and fast. At ${deg(ctx.airC)} air temperature, you were soaked through with no quick way to dry off${ctx.light !== 'day' ? ' in the dark' : ''}.`,
        improvement: 'Stay out of cold water. Cross where you can stay dry, or not at all.',
        scores: { hazards: [0, 3] },
      };
    },
  },

  'darkness-prep': {
    title: 'Preparing for the long night',
    principles: ['winter-kit'],
    choices: {
      prepared: 'Had a flashlight and spare batteries as darkness fell',
      'light-only': 'Had a flashlight but no spare power',
      'no-light': 'Had no light source as darkness fell',
    },
    evaluate(ctx, choice, extra): Evaluation {
      if (choice === 'prepared')
        return {
          verdict: 'strong',
          summary: 'Darkness fell at about 5 PM and you had light and spare power.',
          rationale: `December nights are long. You were near ${ctx.location} with light to work by.`,
          scores: { preparedness: [2, 2] },
        };
      if (choice === 'light-only')
        return {
          verdict: 'sound',
          summary: 'Darkness fell and you had a flashlight but no spare batteries.',
          rationale: `Your flashlight had about ${Math.round((extra.charge as number) ?? 0)}% charge left with fifteen hours of darkness ahead. Spare batteries were in the equipment shed.`,
          improvement: 'Carry spare power for your light. Winter nights are long, and cold drains batteries.',
          scores: { preparedness: [1, 2] },
        };
      return {
        verdict: 'poor',
        summary: 'Darkness fell and you had no light.',
        rationale: `You were near ${ctx.location} in ${ctx.weather}. Without light, the trail, the river and the cabin door all became hard to find.`,
        improvement: 'A flashlight was in the landing-zone crate. Pick up light before you need it.',
        scores: { preparedness: [0, 2] },
      };
    },
  },

  'off-route': {
    title: 'Losing the trail',
    principles: ['stop-lost'],
    choices: {
      reoriented: 'Stopped to check the map or compass after leaving the trail',
      wandered: 'Kept moving off-trail without checking position',
    },
    evaluate(ctx, choice, extra): Evaluation {
      if (choice === 'reoriented')
        return {
          verdict: 'strong',
          summary: 'You left the trail, then stopped to check your map or compass.',
          rationale: `You were about ${Math.round((extra.distance as number) ?? 0)} m from the nearest trail and noticed early, before you had gone too far.`,
          scores: { hazards: [2, 2] },
        };
      return {
        verdict: 'risky',
        summary: 'You moved off-trail for a long time without checking your position.',
        rationale: `${has(ctx, 'map') || has(ctx, 'compass') ? 'You had navigation tools but did not use them.' : 'You had no map or compass to check.'} In falling snow, your own tracks fill in and the forest looks the same in every direction.`,
        improvement: 'If you are unsure where you are, stop, think, observe and plan before moving further.',
        scores: { hazards: [0, 2] },
      };
    },
  },

  'distress-message': {
    title: 'Composing the distress transmission',
    principles: ['emergency-communication', 'trip-plan'],
    choices: { sent: 'Sent a distress message from Relay Tower 3' },
    evaluate(ctx, _choice, extra): Evaluation {
      const locOk = extra.location === 'tower';
      const condOk = extra.conditionAccurate === true;
      const needOk = extra.need === 'evac';
      const pts = (locOk ? 2 : 0) + (condOk ? 1 : 0) + (needOk ? 1 : 0);
      const issues: string[] = [];
      if (!locOk) issues.push(extra.location === 'vague' ? 'your location was vague, so the crew had to search wider' : 'you reported the wrong location');
      if (!condOk) issues.push('your reported condition did not match your actual state');
      if (!needOk) issues.push('you did not clearly ask for evacuation');
      return {
        verdict: pts === 4 ? 'strong' : pts >= 2 ? 'sound' : 'poor',
        summary: pts === 4 ? 'Your message was specific and accurate.' : 'Your message reached dispatch but was missing key details.',
        rationale: pts === 4 ? `You gave the exact location, an accurate condition (${ctx.health < 60 || ctx.warmth < 40 ? 'injured or cold' : 'uninjured'}), and a clear request.` : `In this scenario ${issues.join('; ')}.`,
        improvement: pts === 4 ? undefined : 'Give a precise location, an honest account of your condition, and a clear request.',
        scores: { communication: [pts, 4] },
      };
    },
  },

  'signal-method': {
    title: 'Signaling the rescue helicopter',
    principles: ['signaling'],
    choices: {
      flare: 'Lit a signal flare',
      flashlight: 'Flashed a light signal in threes',
      none: 'Waited without signaling',
    },
    evaluate(ctx, choice): Evaluation {
      if (choice === 'none')
        return {
          verdict: 'risky',
          summary: 'The crew searched the clearing edge before spotting you.',
          rationale: `Against fresh snow and dark trees, a person under the tree line is hard to see from the air${ctx.snow > 0.1 ? ', especially in falling snow' : ''}.`,
          improvement: 'Signal actively: a flare, flashes of light, bright colors, or any signal repeated three times.',
          scores: { communication: [0, 2] },
        };
      return {
        verdict: 'strong',
        summary: choice === 'flare' ? 'The red flare marked your position against the snow right away.' : 'Your three flashes of light marked your position.',
        rationale: 'An active, recognizable signal shortened the search.',
        scores: { communication: [2, 2] },
      };
    },
  },

  'work-pace': {
    title: 'Chopping firewood',
    principles: ['overexertion', 'dress-layers', 'stay-dry'],
    choices: {
      paced: 'Opened the parka and paced the work',
      sweated: 'Kept everything zipped and worked fast',
    },
    evaluate(ctx, choice): Evaluation {
      if (choice === 'paced')
        return {
          verdict: 'strong',
          summary: 'You vented your layers and kept the work steady.',
          rationale: 'Felling and bucking a tree is hard work. Opening up and slowing down let you warm up without soaking your base layers in sweat, so they still insulated when you stopped.',
          scores: { warmth: [2, 2], resources: [1, 1] },
        };
      return {
        verdict: 'risky',
        summary: 'You sweated through your layers chopping wood.',
        rationale: `You got the wood faster, but sweat soaked the inner layers${ctx.wetness > 40 ? ', which were already damp' : ''}. Damp clothing insulates far less, and once you stopped working the cold caught up.`,
        improvement: 'Open your parka or take off a layer before hard work, and pace it so you do not sweat.',
        scores: { warmth: [0, 2], resources: [1, 1] },
      };
    },
  },

  'fire-base': {
    title: 'Building a fire on snow',
    principles: ['fire-cold'],
    choices: {
      base: 'Laid a base of green poles on the snow, then lit the fire',
      snow: 'Lit the fire straight on the snow',
    },
    evaluate(_ctx, choice): Evaluation {
      if (choice === 'base')
        return {
          verdict: 'strong',
          summary: 'Your fire burned on a dry base of green poles.',
          rationale: 'The green poles kept the fire up out of the snow as it melted, so tinder, kindling and wood burned instead of drowning in slush.',
          scores: { warmth: [2, 2], resources: [2, 2] },
        };
      return {
        verdict: 'poor',
        summary: 'Your fire melted down into the snow.',
        rationale: 'With nothing under it, the fire melted the snow beneath itself and sank into the meltwater. You used a tinder bundle, kindling and an armload of wood for a few minutes of heat.',
        improvement: 'On snow, lay green poles side by side, with a second layer across them, before you light the fire.',
        scores: { warmth: [0, 2], resources: [0, 2] },
      };
    },
  },

  'snare-set': {
    title: 'Getting food: setting a snare',
    principles: ['snares', 'fire-cold'],
    choices: {
      'after-fire': 'Set a snare on a hare run once a fire was going',
      'before-fire': 'Set a snare on a hare run before making any fire',
    },
    evaluate(ctx, choice): Evaluation {
      if (choice === 'after-fire')
        return {
          verdict: 'strong',
          summary: 'You set a snare on an active hare run, after you had fire.',
          rationale: 'You put warmth first and food second, and placed the snare on a run where hares were clearly travelling.',
          scores: { resources: [2, 2] },
        };
      return {
        verdict: 'sound',
        summary: 'You set a snare on an active hare run before making a fire.',
        rationale: `A good spot: hares were clearly using the run. But food can wait days; warmth cannot${ctx.warmth < 50 ? ', and you were already getting cold' : ''}.`,
        improvement: 'In the cold, get a fire going first. Then think about food.',
        scores: { resources: [1, 2] },
      };
    },
  },

  'moose-encounter': {
    title: 'Meeting a moose',
    principles: ['moose-space'],
    choices: {
      'gave-space': 'Backed off and gave the moose room',
      'took-cover': 'Got away when the moose charged',
      'curled-up': 'Curled up and held still when the moose knocked you down',
      charged: 'Kept moving while the moose was on you',
    },
    evaluate(_ctx, choice): Evaluation {
      if (choice === 'gave-space')
        return {
          verdict: 'strong',
          summary: 'You read the warning signs and gave the moose room.',
          rationale: 'When the moose stopped feeding and laid its ears back, you moved away. It went back to browsing.',
          scores: { hazards: [2, 2] },
        };
      if (choice === 'took-cover')
        return {
          verdict: 'sound',
          summary: 'You got too close and it charged, but you got away.',
          rationale: 'Unlike a bear, a moose will not chase you far, and you can get round a tree faster than it can. Most charges are bluffs, but there is no telling which.',
          improvement: 'Give moose lots of space. When it stops feeding, lays its ears back or walks toward you, you are already too close.',
          scores: { hazards: [1, 2] },
        };
      if (choice === 'curled-up')
        return {
          verdict: 'risky',
          summary: 'The moose knocked you down; you curled up and held still until it left.',
          rationale: 'A moose that knocks someone down may stomp and kick with all four feet. Curling up, protecting your head and holding still until it is well away is what ADF&G advises, and it moved off.',
          improvement: 'Do not let it get that close: back off at the first warning signs, and if it charges, run and get behind a tree.',
          scores: { hazards: [1, 2] },
        };
      return {
        verdict: 'poor',
        summary: 'The moose knocked you down, and you kept moving while it stomped.',
        rationale: 'The moose showed its warning signs (it stopped feeding, laid its ears back and raised its hackles) before it came at you. On the ground, moving keeps it striking; curling up and holding still shows it you are no threat.',
        improvement: 'Give moose lots of space; if it charges, run and get behind a tree; if it knocks you down, curl up, protect your head and hold still until it is well away.',
        scores: { hazards: [0, 2] },
      };
    },
  },

  'bear-encounter': {
    title: 'Meeting the grizzly',
    principles: ['bear-safety'],
    choices: {
      'backed-away': 'Faced the bear and backed away slowly',
      ran: 'Ran from the bear',
      'played-dead': 'Played dead when the bear attacked',
      fought: 'Struggled while the bear was attacking',
      'fought-back': 'Fought back when the attack went on',
      shot: 'Shot at the bear',
    },
    evaluate(_ctx, choice): Evaluation {
      switch (choice) {
        case 'backed-away':
          return {
            verdict: 'strong',
            summary: 'You faced the bear and backed away slowly, and it lost interest.',
            rationale: 'Running can set a bear chasing, and you cannot outrun one. Standing your ground, talking calmly and backing away gives it room without looking like prey.',
            scores: { hazards: [2, 2] },
          };
        case 'played-dead':
          return {
            verdict: 'sound',
            summary: 'When the bear attacked, you played dead until it left.',
            rationale: 'In a defensive attack by a brown or grizzly bear, playing dead (flat on your stomach, hands behind your neck) shows you are no threat, and the attack usually ends sooner.',
            improvement: 'Better still is never letting it get that close: when it first notices you, face it, talk calmly and back away slowly.',
            scores: { hazards: [1, 2] },
          };
        case 'ran':
          return {
            verdict: 'poor',
            summary: 'You ran from the bear, and it chased you.',
            rationale: 'You cannot outrun a bear, and running can trigger a chase.',
            improvement: 'Stand your ground, talk to it calmly and back away slowly. If it follows, stop and hold your ground.',
            scores: { hazards: [0, 2] },
          };
        case 'fought-back':
          return {
            verdict: 'sound',
            summary: 'When the attack went on, you fought back and it broke off.',
            rationale: 'Playing dead is the advice when a brown bear first makes contact, because a defensive attack usually stops once you are no threat. If the attack persists, ADF&G and the NPS both say to fight back.',
            improvement: 'Play dead from the first contact: flat on your stomach, hands over the back of your neck, and keep still. Better still, back away slowly before it ever charges.',
            scores: { hazards: [1, 2] },
          };
        case 'fought':
          return {
            verdict: 'risky',
            summary: 'You struggled while the bear was on you.',
            rationale: 'A grizzly attacking in defense usually stops once you are no threat. Struggling keeps it attacking. Fighting back is the advice only if the attack goes on.',
            improvement: 'Play dead: flat on your stomach, hands clasped behind your neck, legs spread, and stay still until it leaves.',
            scores: { hazards: [0, 2] },
          };
        default:
          return {
            verdict: 'risky',
            summary: 'You shot at the grizzly.',
            rationale: 'A wounded bear is more dangerous, not less, and a grizzly takes more than one well-placed shot. Shooting a bear is a last resort in defense of life, and in Alaska it then has to be reported to the state.',
            improvement: 'Avoid the bear first: give it room, back away slowly, and keep away from its den.',
            scores: { hazards: [1, 2] },
          };
      }
    },
  },

  'hunt-shot': {
    title: 'Taking a shot',
    principles: ['hunting-ethics'],
    choices: {
      clean: 'Hit the heart and lungs with the first shot',
      wounded: 'Wounded the animal with the first shot',
    },
    evaluate(_ctx, choice, extra): Evaluation {
      const far = typeof extra.distance === 'number' && extra.distance > 183;
      if (choice === 'clean')
        return {
          verdict: far ? 'sound' : 'strong',
          summary: `A clean shot, just behind the front shoulder${far ? ', but from a long way off' : ''}.`,
          rationale: 'A hit in the heart and lungs kills quickly. The animal still ran a short way before it fell.',
          improvement: far ? 'Most hunters should keep shots under 200 yards. Get closer before you shoot.' : undefined,
          scores: { resources: [2, 2] },
        };
      return {
        verdict: 'poor',
        summary: 'The first shot wounded the animal instead of killing it.',
        rationale: 'A hit outside the heart and lungs leaves an animal wounded and suffering, and it can run far before it dies. Every cartridge counts here.',
        improvement: 'Get closer, steady the rifle (crouch, hold your breath), and aim just behind the near front shoulder. Only take a shot you are sure of.',
        scores: { resources: [0, 2] },
      };
    },
  },
} satisfies Record<string, DecisionDef>;

export type DecisionType = keyof typeof DECISIONS;
