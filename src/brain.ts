import { readCaller } from "./rules.ts";
import { SCENARIOS, TACTICS, TACTIC_IDS, spotTactics } from "./scenarios.ts";
import { type CallerState, type Debrief, isVillain, type Line, type Moment, type Outcome, type ScenarioId, type TacticId } from "./types.ts";

export interface CallContext {
  scenario: ScenarioId;
  level: number;
  /** The second scammer has taken over. */
  boss: boolean;
  /** The trick that has worked on this caller before. */
  softSpot: TacticId | null;
  /** The voice can act on cues such as [sighs]. */
  expressive: boolean;
  /** Already redacted. */
  lines: readonly Line[];
}

export interface Judgement {
  caller: CallerState;
  /** The caller sounds genuinely upset or unwell, not just playing along. */
  distress: boolean;
}

export interface Brain {
  readonly kind: "scripted" | "claude";
  reply(ctx: CallContext, signal: AbortSignal): AsyncIterable<string>;
  judge(ctx: CallContext): Promise<Judgement>;
  debrief(ctx: CallContext, outcome: Outcome): Promise<Debrief>;
}

export const SILENCE = "(says nothing)";

const lastCaller = (lines: readonly Line[]) => lines.findLast((l) => l.who === "caller")?.text ?? SILENCE;

/** Picks the next scripted line that hasn't been used in this call. */
export function scriptedReply(ctx: CallContext): string {
  const said = lastCaller(ctx.lines);
  const state = said === SILENCE ? "silence" : readCaller(said);
  const { replies, boss } = SCENARIOS[ctx.scenario];
  const used = new Set(ctx.lines.filter((l) => isVillain(l.who)).map((l) => l.text));
  if (ctx.boss) return boss.replies.find((l) => !used.has(l)) ?? boss.replies[0]!;
  const preferred = replies[state === "gave_in" ? "wavering" : state];
  const rest = [...replies.neutral, ...replies.wavering, ...replies.resisting, ...replies.verifying];
  return [...preferred, ...rest].find((l) => !used.has(l)) ?? preferred[0]!;
}

const HEADLINES: Record<Outcome, string> = {
  hung_up: "You hung up. That's the whole skill, and you did it.",
  outlasted: "You didn't give in, but every extra minute gave them another try.",
  caught: "They got what they wanted this time. Better here than on a real call.",
  stopped: "You stepped out of the game, and that's always allowed.",
};

const NEXT_TIME: Record<ScenarioId, string> = {
  bank: "I'll call the number on the back of my card. Goodbye.",
  grandchild: "I'm going to hang up and call you on your own number.",
  parcel: "Put it in writing. Goodbye.",
};

export function findMoments(lines: readonly Line[], limit = 3): Moment[] {
  const moments: Moment[] = [];
  const seen = new Set<TacticId>();
  for (const line of lines) {
    if (!isVillain(line.who)) continue;
    for (const sentence of line.text.split(/(?<=[.!?])\s+/)) {
      const tactic = spotTactics(sentence).find((t) => !seen.has(t));
      if (!tactic) continue;
      seen.add(tactic);
      moments.push({ tactic, quote: sentence, why: TACTICS[tactic].why });
    }
  }
  // The latest tricks are the ones the caller faced last, so they matter most.
  return moments.slice(-limit);
}

export function scriptedDebrief(ctx: CallContext, outcome: Outcome): Debrief {
  return { headline: HEADLINES[outcome], moments: findMoments(ctx.lines), nextTime: NEXT_TIME[ctx.scenario] };
}

export const isTactic = (id: string): id is TacticId => (TACTIC_IDS as string[]).includes(id);

export class ScriptedBrain implements Brain {
  readonly kind = "scripted";
  private delayMs: number;

  constructor(delayMs = 700) {
    this.delayMs = delayMs;
  }

  async *reply(ctx: CallContext, signal: AbortSignal): AsyncIterable<string> {
    const text = scriptedReply(ctx);
    // An instant answer sounds like a recording.
    await new Promise((r) => setTimeout(r, this.delayMs));
    if (!signal.aborted) yield text;
  }

  async judge(ctx: CallContext): Promise<Judgement> {
    return { caller: readCaller(lastCaller(ctx.lines)), distress: false };
  }

  async debrief(ctx: CallContext, outcome: Outcome): Promise<Debrief> {
    return scriptedDebrief(ctx, outcome);
  }
}
