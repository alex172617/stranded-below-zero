/**
 * Minimal typed publish/subscribe bus. Every gameplay system communicates
 * through events so that one action (e.g. choosing a route) can influence
 * several independent systems (weather exposure, survival, decisions, audio).
 */
import type { GameEvents } from './events';

type Handler<T> = (payload: T) => void;

export class EventBus {
  private handlers = new Map<keyof GameEvents, Set<Handler<any>>>();
  /** Every event, in order, for debugging and tests. */
  readonly history: { type: keyof GameEvents; payload: unknown; at: number }[] = [];
  keepHistory = false;

  on<K extends keyof GameEvents>(type: K, fn: Handler<GameEvents[K]>): () => void {
    let set = this.handlers.get(type);
    if (!set) this.handlers.set(type, (set = new Set()));
    set.add(fn);
    return () => set!.delete(fn);
  }

  emit<K extends keyof GameEvents>(type: K, payload: GameEvents[K]): void {
    if (this.keepHistory) this.history.push({ type, payload, at: performance.now() });
    const set = this.handlers.get(type);
    if (!set) return;
    for (const fn of [...set]) fn(payload);
  }

  clear(): void {
    this.handlers.clear();
    this.history.length = 0;
  }
}
