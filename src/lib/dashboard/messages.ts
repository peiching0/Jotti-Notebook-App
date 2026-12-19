/**
 * Dashboard messages (R14.8, R14.9). Pure and deterministic: the message is
 * chosen from the date, so it is stable during a day and changes daily.
 */

/** R14.9: shown instead of a motivational message when the student has no content yet. */
export const FIRST_NOTE_MESSAGE = "Create your first note to get started.";

export const MOTIVATIONAL_MESSAGES: readonly string[] = [
  "Small steps every day add up to big results.",
  "Focus on progress, not perfection.",
  "You have what it takes. Start with one task.",
  "A little studying today makes tomorrow easier.",
  "Consistency beats cramming.",
  "Break it into small pieces and begin.",
  "Every page you write is a page you will remember.",
  "Your effort today is an investment in your future.",
  "Take a breath, pick one thing, and do it well.",
  "Mistakes are proof that you are learning.",
  "Start now. Momentum will follow.",
  "You are closer to your goals than you were yesterday.",
  "Rest when you need to, then keep going.",
  "Curiosity is the best study habit.",
];

/** Shown when everything the student planned is done (progress is 100%). */
export const ALL_DONE_MESSAGES: readonly string[] = [
  "Everything is done. Congratulations, enjoy the rest of your day!",
  "All tasks complete. Great work, you earned a break!",
];

/** Stable 32-bit FNV-1a hash of a string. */
function hash(value: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/**
 * The message for `today` (YYYY-MM-DD): same date, same message. At 100%
 * progress a congratulation from ALL_DONE_MESSAGES is chosen instead.
 */
export function pickMotivationalMessage(today: string, progressPercent: number | null): string {
  const list = progressPercent === 100 ? ALL_DONE_MESSAGES : MOTIVATIONAL_MESSAGES;
  return list[hash(today) % list.length];
}
