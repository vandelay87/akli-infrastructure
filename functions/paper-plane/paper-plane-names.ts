/**
 * Display-name rules for the Paper Plane leaderboard: 3 to 16 characters
 * after trimming, using only letters, numbers, spaces, hyphens and
 * underscores, and nothing on the block list. Names need not be unique.
 */

export type NameProblem = "missing" | "too-short" | "too-long" | "invalid-characters" | "blocked";

export type NameCheck =
  | { valid: true; name: string }
  | { valid: false; reason: NameProblem; message: string };

const MIN_LENGTH = 3;
const MAX_LENGTH = 16;
// ASCII only: other scripts' look-alike letters would slip past the block list.
const ALLOWED = /^[A-Za-z0-9 _-]+$/;

/**
 * Blocked wherever they appear, once separators are removed and common
 * look-alike digits mapped back to letters, so "f_u-c k" and "sh1t" are
 * caught. Only words that rarely sit inside innocent words belong here.
 */
const BLOCKED_ANYWHERE = [
  "fuck",
  "shit",
  "nigger",
  "nigga",
  "faggot",
  "bitch",
  "whore",
  "wank",
  "bollock",
  "twat",
  "retard",
  "rapist",
  "nazi",
  "hitler",
  "kike",
  "spastic",
];

/**
 * Blocked only as a whole word, or as the whole name once squashed, since
 * they also occur inside ordinary words (Scunthorpe, Dickens, Cockburn).
 */
const BLOCKED_WORDS = [
  "cunt",
  "dick",
  "cock",
  "pussy",
  "slut",
  "fag",
  "rape",
  "piss",
  "arse",
  "ass",
  "asshole",
  "tits",
  "cum",
  "porn",
  "paki",
  "chink",
  "spic",
  "coon",
];

const LOOK_ALIKES: Record<string, string> = {
  "0": "o",
  "1": "i",
  "3": "e",
  "4": "a",
  "5": "s",
  "7": "t",
  "8": "b",
};

const unLeet = (text: string): string => text.replace(/[0134578]/g, (d) => LOOK_ALIKES[d]);

const isBlocked = (name: string): boolean => {
  const lower = unLeet(name.toLowerCase());
  const squashed = lower.replace(/[ _-]/g, "");
  const words = lower.split(/[ _-]+/);
  return (
    BLOCKED_ANYWHERE.some((word) => squashed.includes(word)) ||
    BLOCKED_WORDS.some((word) => squashed === word || words.includes(word))
  );
};

export const checkDisplayName = (input: unknown): NameCheck => {
  if (typeof input !== "string" || input.trim() === "") {
    return { valid: false, reason: "missing", message: "Choose a display name." };
  }
  const name = input.trim();
  const length = name.length;
  if (length < MIN_LENGTH) {
    return {
      valid: false,
      reason: "too-short",
      message: `Names must be at least ${MIN_LENGTH} characters.`,
    };
  }
  if (length > MAX_LENGTH) {
    return {
      valid: false,
      reason: "too-long",
      message: `Names must be at most ${MAX_LENGTH} characters.`,
    };
  }
  if (!ALLOWED.test(name)) {
    return {
      valid: false,
      reason: "invalid-characters",
      message: "Names may only use letters, numbers, spaces, hyphens and underscores.",
    };
  }
  if (isBlocked(name)) {
    return { valid: false, reason: "blocked", message: "That name is not allowed." };
  }
  return { valid: true, name };
};
