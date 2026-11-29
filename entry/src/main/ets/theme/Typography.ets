// Scalable typography ramp matching Kettu's 7 mobile text sizes.

export const TEXT_SCALE_STEPS: number[] = [0.85, 0.92, 1.0, 1.08, 1.16, 1.24, 1.32];

export function scaledFont(baseFp: number, stepIndex: number): number {
  const clamped = Math.max(0, Math.min(TEXT_SCALE_STEPS.length - 1, stepIndex));
  return Math.round(baseFp * TEXT_SCALE_STEPS[clamped] * 10) / 10;
}

export const MONO_FONT_FAMILY: string = 'monospace';
