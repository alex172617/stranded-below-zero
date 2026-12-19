/** Keyboard and pointer-lock mouse input. */

export class Input {
  readonly keys = new Set<string>();
  private pressed = new Set<string>();
  mouseDX = 0;
  mouseDY = 0;
  locked = false;
  /**
   * True when the browser refused pointer lock (e.g. embedded/sandboxed
   * browsers such as an editor's preview pane). Mouse look then falls back
   * to click-and-drag.
   */
  lockBlocked = false;
  private dragging = false;
  private lastX = 0;
  private lastY = 0;
  onLockChange: (locked: boolean) => void = () => {};
  onLockError: () => void = () => {};
  /** Raw keydown hook for UI layers (returns true if consumed). */
  onKey: (code: string, e: KeyboardEvent) => boolean = () => false;

  constructor(private canvas: HTMLCanvasElement) {
    window.addEventListener('keydown', (e) => {
      if (e.repeat) {
        if (['Space', 'Tab'].includes(e.code)) e.preventDefault();
        return;
      }
      if (['Tab', 'Space', 'F1'].includes(e.code)) e.preventDefault();
      if (this.onKey(e.code, e)) return;
      this.keys.add(e.code);
      this.pressed.add(e.code);
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.keys.clear());
    document.addEventListener('mousemove', (e) => {
      if (this.locked) {
        // Ignore spurious huge deltas some browsers emit when locking.
        if (Math.abs(e.movementX) > 400 || Math.abs(e.movementY) > 400) return;
        this.mouseDX += e.movementX;
        this.mouseDY += e.movementY;
      } else if (this.dragging) {
        // Fallback drag-to-look when pointer lock is unavailable.
        const dx = e.clientX - this.lastX;
        const dy = e.clientY - this.lastY;
        this.lastX = e.clientX;
        this.lastY = e.clientY;
        if (Math.abs(dx) > 400 || Math.abs(dy) > 400) return;
        this.mouseDX += dx * 1.5;
        this.mouseDY += dy * 1.5;
      }
    });
    canvas.addEventListener('mousedown', (e) => {
      if (this.locked || e.button !== 0) return;
      this.dragging = true;
      this.lastX = e.clientX;
      this.lastY = e.clientY;
      canvas.style.cursor = 'grabbing';
    });
    const endDrag = () => {
      this.dragging = false;
      canvas.style.cursor = '';
    };
    window.addEventListener('mouseup', endDrag);
    window.addEventListener('blur', endDrag);
    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === this.canvas;
      if (this.locked) {
        this.lockBlocked = false;
        endDrag();
      } else this.keys.clear();
      this.onLockChange(this.locked);
    });
    document.addEventListener('pointerlockerror', () => this.failLock());
    document.addEventListener('mousedown', (e) => {
      if (!this.locked) return;
      if (e.button === 0) this.pressed.add('MouseLeft');
      if (e.button === 2) this.keys.add('MouseRight');
    });
    document.addEventListener('mouseup', (e) => {
      if (e.button === 2) this.keys.delete('MouseRight');
    });
    // The right button aims the rifle: no context menu over the game.
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  lock() {
    if (this.locked) return;
    if (typeof this.canvas.requestPointerLock !== 'function') {
      this.failLock();
      return;
    }
    try {
      const p = this.canvas.requestPointerLock() as unknown as Promise<void> | undefined;
      p?.catch?.(() => this.failLock());
    } catch {
      this.failLock();
    }
  }

  private failLock() {
    if (this.locked) return;
    this.lockBlocked = true;
    this.onLockError();
  }

  unlock() {
    if (document.pointerLockElement) document.exitPointerLock();
  }

  /** True once per key press. */
  consume(code: string): boolean {
    if (this.pressed.has(code)) {
      this.pressed.delete(code);
      return true;
    }
    return false;
  }

  down(code: string) {
    return this.keys.has(code);
  }

  endFrame() {
    this.pressed.clear();
    this.mouseDX = 0;
    this.mouseDY = 0;
  }
}
