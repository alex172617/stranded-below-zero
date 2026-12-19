import './ui/styles.css';
import { Game } from './core/Game';

function webgl2Supported(): boolean {
  try {
    const c = document.createElement('canvas');
    return !!c.getContext('webgl2');
  } catch {
    return false;
  }
}

const canvas = document.getElementById('scene') as HTMLCanvasElement;
const ui = document.getElementById('ui') as HTMLDivElement;

if (!webgl2Supported()) {
  ui.innerHTML = `
    <div class="loading" style="pointer-events:auto">
      <div class="inner">
        <div class="eyebrow">Wilderness Survival Simulator</div>
        <h1 class="title-xl">STRANDED</h1>
        <div class="error">This browser or device does not support WebGL2, which STRANDED: Below Zero needs for 3D rendering.<br><br>
        Try a current version of Chrome, Edge, Firefox or Safari on a desktop computer, and make sure hardware acceleration is turned on.</div>
      </div>
    </div>`;
} else {
  const game = new Game(canvas, ui);
  game.init().catch((err) => {
    console.error(err);
    game.screens?.loadError(`Something went wrong while loading: ${err instanceof Error ? err.message : String(err)}. Please reload the page.`);
  });
}
