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
  ['est_aurora', 0, 330],
  ['est_forest', 0, 270],
  ['est_valley', 0, 270],
  // Arrival and deployment
  ['heli_approach', 0, 330],
  ['heli_seat', 0, 260],
  ['deploy', 60, 480],
  ['gear', 0, 240],
  // Exploration and the emergency
  ['trail', 0, 360],
  ['cabin_arrive', 0, 240],
  ['stove', 0, 240],
  ['broadcast1', 0, 300],
  ['broadcast2', 0, 360],
  // The storm night and the morning
  ['blizzard', 0, 300],
  ['bed', 0, 300],
  ['generator', 0, 240],
  ['dispatch', 0, 360],
  // Day two: mechanics
  ['map', 0, 210],
  ['fell', 60, 360],
  ['fire', 60, 360],
  // Survival and the wild
  ['moose', 60, 540],
  ['bridge', 0, 390],
  ['rifle', 60, 560],
  ['bear', 150, 600],
  ['bear_down', 60, 700],
  // The relay tower
  ['tower_walk', 0, 330],
  ['panel', 30, 330],
  ['panel', 690, 810],
  ['est_tower', 0, 300],
  // Rescue
  ['flare', 0, 540],
  ['landing', 0, 480],
  ['outro', 0, 640],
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
