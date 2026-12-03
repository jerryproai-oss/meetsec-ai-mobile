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

const SINGLE_PHRASE_NOTES: ChimeNote[] = [
  { freq: 523.25, startSec: 0.0, durationSec: 0.32, velocity: 0.86 }, // C5
  { freq: 698.46, startSec: 0.12, durationSec: 0.32, velocity: 0.9 }, // F5
  { freq: 880.0, startSec: 0.24, durationSec: 0.34, velocity: 0.95 }, // A5
  { freq: 1046.5, startSec: 0.36, durationSec: 0.38, velocity: 1.0 }, // C6
  { freq: 880.0, startSec: 0.48, durationSec: 0.32, velocity: 0.9 }, // A5
  { freq: 698.46, startSec: 0.6, durationSec: 0.34, velocity: 0.85 }, // F5
];

const PHRASE_STRIDE_SEC = 0.78;

const buildThsrChimeNotes = (repeats: number): { notes: ChimeNote[]; voiceDelayMs: number } => {
  const safeRepeats = Math.max(1, Math.min(6, Math.round(repeats)));
  const notes: ChimeNote[] = [];

  for (let i = 0; i < safeRepeats; i++) {
    const offset = i * PHRASE_STRIDE_SEC;
    for (const n of SINGLE_PHRASE_NOTES) {
      notes.push({
        freq: n.freq,
        startSec: offset + n.startSec,
        durationSec: n.durationSec,
        velocity: n.velocity,
      });
    }
  }

  // Warm station chime resolution chord (C5 + F5 + A5) after the final phrase
  const chordStartSec = safeRepeats * PHRASE_STRIDE_SEC;
  notes.push(
    { freq: 523.25, startSec: chordStartSec, durationSec: 0.85, velocity: 0.65 },
    { freq: 698.46, startSec: chordStartSec, durationSec: 0.9, velocity: 0.72 },
    { freq: 880.0, startSec: chordStartSec, durationSec: 0.85, velocity: 0.6 }
  );

  const voiceDelayMs = Math.round((chordStartSec + 0.31) * 1000);
  return { notes, voiceDelayMs };
};

const scheduleBellNote = (
  ctx: AudioContext,
  destination: AudioNode,
  note: ChimeNote,
  baseTime: number,
  masterGainScale: number
) => {
  const start = baseTime + note.startSec;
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
};

/**
 * Plays the THSR departure chime (defaulting to 3 motif repeats) and returns
 * the recommended delay (ms) before starting a spoken announcement cleanly.
 */
export const playThsrDepartureChime = (
  ctx: AudioContext,
  options?: { gentle?: boolean; repeats?: number }
): number => {
  const gentle = Boolean(options?.gentle);
  const repeats = options?.repeats ?? 3;
  const { notes, voiceDelayMs } = buildThsrChimeNotes(repeats);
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

  return voiceDelayMs;
};
