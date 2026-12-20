// Assembles the trailer from the recorded clips (dev tooling only, not part of the game).
// The edit list gives each shot's in and out frame (60 fps); the cut is exactly 3:00.
// node scripts/trailer/edit.mjs [out.mp4]
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FFMPEG, FPS } from './rig.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, '..', '..', 'assets-src', 'trailer');
const CLIPS = path.join(OUT, 'clips');

// [shot, first frame, end frame (exclusive)]
export const EDIT = [
  // 0:00 Establishing
  ['est_aurora', 0, 270],
  ['est_forest', 0, 270],
  ['est_valley', 0, 240],
  // Day 1: the drop
  ['heli_approach', 0, 240],
  ['heli_seat', 0, 240],
  ['deploy', 60, 390],
  ['gear', 0, 240],
  // Day 1: shelter and heat first, then water, food and the first night
  ['trail', 0, 210],
  ['cabin_arrive', 0, 240],
  ['stove', 0, 240],
  ['broadcast1', 0, 300],
  ['broadcast2', 0, 330],
  ['snare', 30, 270],
  ['hare', 60, 330],
  ['cook', 0, 300],
  ['bed', 0, 210],
  // Day 2: at first light, the map and the tower; what is broken
  ['map', 0, 210],
  ['bridge', 0, 300],
  ['tower_walk', 0, 270],
  ['inspect', 0, 360],
  // Day 2: firewood, and the wild
  ['fell', 60, 330],
  ['fire', 60, 300],
  ['moose', 60, 450],
  ['rifle', 100, 520],
  ['bear', 150, 570],
  ['bear_down', 60, 600],
  // Day 2: the repair, the call, the blizzard night
  ['panel', 30, 300],
  ['panel', 690, 810],
  ['dispatch', 180, 600],
  ['blizzard', 0, 300],
  ['bed2', 0, 180],
  // Day 3: the coordinates, the walk out, the rescue
  ['coords', 360, 660],
  ['evac_walk', 0, 270],
  ['flare', 0, 450],
  ['landing', 0, 300],
  ['outro', 0, 600],
];

const total = EDIT.reduce((s, [, a, b]) => s + (b - a), 0);
console.log(`${EDIT.length} shots, ${total} frames = ${(total / FPS).toFixed(2)} s`);
if (total !== 180 * FPS) {
  console.error(`edit is ${total} frames, not ${180 * FPS}`);
  process.exit(1);
}
for (const [n] of EDIT) if (!fs.existsSync(path.join(CLIPS, `${n}.mp4`))) {
  console.error(`missing clip ${n}`);
  process.exit(1);
}

const out = process.argv[2] ?? path.join(OUT, 'stranded-below-zero-gameplay-3min.mp4');
const inputs = [];
const parts = [];
EDIT.forEach(([n, a, b], i) => {
  inputs.push('-i', path.join(CLIPS, `${n}.mp4`));
  parts.push(`[${i}:v]trim=start_frame=${a}:end_frame=${b},setpts=PTS-STARTPTS,fps=${FPS}[v${i}]`);
});
// Clean cuts; only the very end fades (the game's own outro fades first).
const concat = `${EDIT.map((_, i) => `[v${i}]`).join('')}concat=n=${EDIT.length}:v=1:a=0,fade=t=out:st=${180 - 0.6}:d=0.6,format=yuv420p[out]`;
const args = ['-y', '-loglevel', 'error', ...inputs, '-filter_complex', [...parts, concat].join(';'), '-map', '[out]', '-an', '-r', String(FPS), '-c:v', 'libx264', '-preset', 'slow', '-crf', '14', '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-t', '180', out];
const r = spawnSync(FFMPEG, args, { stdio: 'inherit' });
if (r.status !== 0) process.exit(r.status ?? 1);
console.log('wrote', out);
