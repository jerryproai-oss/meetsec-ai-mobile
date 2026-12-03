/**
 * Synthesizes a Taiwan High Speed Rail (THSR) inspired departure chime
 * using Web Audio API bell/celesta harmonics (upward & downward arpeggio
 * motif with warm station chime resolution).
 */

interface ChimeNote {
  freq: number;
  startSec: number;
  durationSec: number;
  velocity?: number;
}

const THSR_FULL_NOTES: ChimeNote[] = [
  // Phrase 1: crisp ascending & descending F-major departure motif
  { freq: 523.25, startSec: 0.0, durationSec: 0.34, velocity: 0.85 }, // C5
  { freq: 698.46, startSec: 0.13, durationSec: 0.34, velocity: 0.9 }, // F5
  { freq: 880.0, startSec: 0.26, durationSec: 0.36, velocity: 0.95 }, // A5
  { freq: 1046.5, startSec: 0.39, durationSec: 0.4, velocity: 1.0 }, // C6
  { freq: 880.0, startSec: 0.52, durationSec: 0.34, velocity: 0.9 }, // A5
  { freq: 698.46, startSec: 0.65, durationSec: 0.36, velocity: 0.85 }, // F5

  // Phrase 2: iconic repeating rail departure cadence
  { freq: 523.25, startSec: 0.84, durationSec: 0.34, velocity: 0.88 }, // C5
  { freq: 698.46, startSec: 0.97, durationSec: 0.34, velocity: 0.92 }, // F5
  { freq: 880.0, startSec: 1.1, durationSec: 0.36, velocity: 0.96 }, // A5
  { freq: 1046.5, startSec: 1.23, durationSec: 0.42, velocity: 1.0 }, // C6
  { freq: 880.0, startSec: 1.36, durationSec: 0.34, velocity: 0.9 }, // A5
  { freq: 698.46, startSec: 1.49, durationSec: 0.36, velocity: 0.85 }, // F5

  // Warm station chime resolution chord (F5 + A5 + C6)
  { freq: 523.25, startSec: 1.64, durationSec: 0.85, velocity: 0.65 },
  { freq: 698.46, startSec: 1.64, durationSec: 0.9, velocity: 0.72 },
  { freq: 880.0, startSec: 1.64, durationSec: 0.85, velocity: 0.6 },
];

const THSR_GENTLE_NOTES: ChimeNote[] = [
  { freq: 523.25, startSec: 0.0, durationSec: 0.34, velocity: 0.8 },
  { freq: 698.46, startSec: 0.13, durationSec: 0.34, velocity: 0.85 },
  { freq: 880.0, startSec: 0.26, durationSec: 0.36, velocity: 0.9 },
  { freq: 1046.5, startSec: 0.39, durationSec: 0.42, velocity: 0.95 },
  { freq: 880.0, startSec: 0.52, durationSec: 0.34, velocity: 0.85 },
  { freq: 698.46, startSec: 0.65, durationSec: 0.75, velocity: 0.75 },
  { freq: 523.25, startSec: 0.78, durationSec: 0.8, velocity: 0.65 },
];

const scheduleBellNote = (
  ctx: AudioContext,
  destination: AudioNode,
  note: ChimeNote,
  baseTime: number,
  masterGainScale: number
) => {
  const start = baseTime + note.startSec;
  const end = start + note.durationSec;
  const vel = (note.velocity ?? 0.9) * masterGainScale;

  // Fundamental + bright celesta 2x & shimmer 3x overtones
  const partials: Array<{ ratio: number; weight: number; decayScale: number }> = [
    { ratio: 1.0, weight: 0.24, decayScale: 1.0 },
    { ratio: 1.0018, weight: 0.06, decayScale: 0.95 },
    { ratio: 2.0, weight: 0.075, decayScale: 0.65 },
    { ratio: 3.0, weight: 0.022, decayScale: 0.4 },
  ];

  for (const p of partials) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(note.freq * p.ratio, start);

    const peak = Math.max(0.002, vel * p.weight);
    const partialEnd = start + note.durationSec * p.decayScale;
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.linearRampToValueAtTime(peak, start + 0.009);
    gain.gain.exponentialRampToValueAtTime(0.0001, Math.max(start + 0.05, partialEnd));

    osc.connect(gain);
    gain.connect(destination);
    osc.start(start);
    osc.stop(Math.max(start + 0.06, partialEnd + 0.02));
  }

  // Keep end reference clean
  void end;
};

/**
 * Plays the THSR departure chime and returns the recommended delay (ms)
 * before starting a spoken announcement cleanly after the chime.
 */
export const playThsrDepartureChime = (
  ctx: AudioContext,
  options?: { gentle?: boolean }
): number => {
  const gentle = Boolean(options?.gentle);
  const notes = gentle ? THSR_GENTLE_NOTES : THSR_FULL_NOTES;
  const masterScale = gentle ? 0.72 : 1.0;

  const filter = ctx.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.value = 4600;
  filter.Q.value = 0.7;

  const compressor = ctx.createDynamicsCompressor();
  compressor.threshold.value = -14;
  compressor.knee.value = 18;
  compressor.ratio.value = 4;

  filter.connect(compressor);
  compressor.connect(ctx.destination);

  const now = ctx.currentTime + 0.02;
  for (const note of notes) {
    scheduleBellNote(ctx, filter, note, now, masterScale);
  }

  return gentle ? 1150 : 1950;
};
