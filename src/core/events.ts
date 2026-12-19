import type { DecisionRecord, Consequence } from '../decisions/types';

export type CaptionKind = 'radio' | 'thought' | 'system';

export type MissionOutcome = 'rescued' | 'sheltered' | 'self-rescue' | 'failed' | 'abandoned';

/** All events that flow through the EventBus. */
export interface GameEvents {
  'item:added': { itemId: string; count: number; source: string };
  'item:removed': { itemId: string; count: number; reason: 'used' | 'discarded' | 'consumed' | 'dropped' };
  /** Something did not fit: all pack slots are taken. */
  'inventory:full': { itemId: string };
  'item:used': { itemId: string };
  'flashlight:toggled': { on: boolean };
  'landmark:entered': { id: string };
  'landmark:exited': { id: string };
  'objective:changed': { id: string; text: string };
  'objective:completed': { id: string };
  'chapter:changed': { index: number; title: string };
  caption: { speaker: string; text: string; duration: number; kind: CaptionKind };
  notify: { text: string };
  'weather:changed': { condition: string };
  lightning: { distance: number };
  'player:damaged': { amount: number; cause: string };
  'player:water': { state: 'wading' | 'deep' | 'dry'; depth: number };
  'player:rested': { minutes: number; where: string };
  'water:drank': { source: 'bottle' | 'river'; treated: boolean };
  'bridge:collapsed': Record<string, never>;
  'bridge:rigged': Record<string, never>;
  'tower:powered': Record<string, never>;
  'tower:transmitted': { message: Record<string, string> };
  'heli:inbound': Record<string, never>;
  'heli:arrived': Record<string, never>;
  'signal:used': { method: 'flare' | 'flashlight' | 'none' };
  'decision:recorded': { record: DecisionRecord };
  'consequence:linked': { decisionId: string; consequence: Consequence };
  'mission:ended': { outcome: MissionOutcome; cause: string };
}
