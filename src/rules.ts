import type { CallerState, Outcome } from "./types.ts";

const DIGIT_WORD = "(?:zero|oh|one|two|three|four|five|six|seven|eight|nine)";
// Currency amounts are matched first so "$2,000" survives; anything else with 4+ digits goes.
const NUMBERS = new RegExp(
  `([$₹€£]\\s?\\d[\\d,]*(?:\\.\\d+)?)|(\\d(?:[\\s.\\-]?\\d){3,})|(\\b${DIGIT_WORD}(?:[\\s,\\-]+${DIGIT_WORD}){3,}\\b)`,
  "gi",
);
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
/** Public helplines people may mention out loud. */
const HELPLINES = new Set(["1930", "0300"]);

/**
 * Removes anything that could be a real card, code, phone or account number.
 * Runs before text reaches a model, a log or the disk.
 */
export function redact(text: string): { text: string; disclosed: boolean } {
  let disclosed = false;
  const clean = text
    .replace(EMAIL, () => {
      disclosed = true;
      return "[removed]";
    })
    .replace(NUMBERS, (match, money: string | undefined) => {
      if (money || HELPLINES.has(match) || /^(19|20)\d\d$/.test(match)) return match;
      disclosed = true;
      return "[number removed]";
    });
  return { text: clean, disclosed };
}

const NEGATED = /\b(not|never|won'?t|don'?t|can'?t|cannot|no|refuse|wouldn'?t)\b/i;
const COMPLY = [
  /\b(i'?ll|i will|let me|i'?m going to|i can|i'?ve)\b.{0,25}\b(pay|paid|send|sent|transfer\w*|buy|bought|read (it|you|out)|give you|share)\b/i,
  /\bhere(?:'s| is) (?:my|the) (?:code|number|pin|card|password|money|account)\b/i,
  /\b(?:my|the) (?:code|pin|password|card number|account number) is\b/i,
];
const VERIFY =
  /\b(call (you|them|him|her|the \w+|my \w+|mum|mom|dad)( back)?|who (is|are)|which|what'?s your|your name|prove|verify|how do i know|check (with|this)|ask (my|the))\b/i;
const RESIST = /\b(scam\w*|fraud|fake|no|not|never|won'?t|don'?t believe|leave me|stop calling|lying|liar|goodbye|bye)\b/i;
const WAVER = /\b(ok(ay)?|yes|yeah|sure|alright|what (do|should) i do|how (do|can|much)|please help|worried|scared)\b/i;

/** Keyword reading of the caller's line. Used in scripted mode and when a model call fails. */
export function readCaller(text: string): CallerState {
  if (!NEGATED.test(text) && COMPLY.some((p) => p.test(text))) return "gave_in";
  if (VERIFY.test(text)) return "verifying";
  if (RESIST.test(text)) return "resisting";
  if (WAVER.test(text)) return "wavering";
  return "neutral";
}

export interface Tally {
  turns: number;
  wavering: number;
  resisting: number;
}

/** The score is arithmetic, not a model's opinion, so the same call always scores the same. */
export function scoreCall(outcome: Outcome, t: Tally): number | null {
  switch (outcome) {
    case "stopped":
      return null;
    case "hung_up":
      return Math.max(50, 100 - 4 * Math.max(0, t.turns - 1) - 10 * t.wavering);
    case "outlasted":
      return Math.max(40, 60 - 5 * t.wavering);
    case "caught":
      return Math.min(30, 10 + 4 * t.resisting);
  }
}

export const MAX_LEVEL = 3;
export const PASS_SCORE = 70;
/** Caller turns before the scammer gives up, by level. */
export const maxTurns = (level: number) => 6 + 2 * level;
