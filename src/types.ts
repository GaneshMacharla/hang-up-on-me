/** "boss" is the second scammer, who takes over when the first one is getting nowhere. */
export type Voice = "host" | "scammer" | "boss";
export type Speaker = Voice | "caller";
export type ScenarioId = "bank" | "grandchild" | "parcel";
export type TacticId =
  | "authority"
  | "urgency"
  | "fear"
  | "secrecy"
  | "stay_on_line"
  | "sympathy"
  | "odd_payment"
  | "asks_for_code"
  | "fake_proof";

/** How the caller is holding up, judged from what they just said. */
export type CallerState = "resisting" | "verifying" | "wavering" | "gave_in" | "neutral";
export type Outcome = "hung_up" | "caught" | "outlasted" | "stopped";
export type Phase = "idle" | "intro" | "scam" | "wrapup" | "callback" | "over";

export interface Line {
  who: Speaker;
  text: string;
}

export const isVillain = (who: Speaker) => who === "scammer" || who === "boss";

/** One line of the call with what was going on underneath it. */
export interface ReplayLine extends Line {
  tactics: TacticId[];
  state: CallerState | null;
}

export interface SoftSpot {
  tactic: TacticId;
  calls: number;
}

export interface Moment {
  tactic: TacticId;
  quote: string;
  why: string;
}

export interface Debrief {
  headline: string;
  moments: Moment[];
  nextTime: string;
}

export interface Result extends Debrief {
  outcome: Outcome;
  /** null when the caller stopped the game early. */
  score: number | null;
  seconds: number;
  best: number | null;
  calls: number;
  nextLevel: number;
  replay: ReplayLine[];
  /** The trick that has worked on this caller most often, across calls. */
  softSpot: SoftSpot | null;
}

/** Browser (later: Twilio adapter) to game. */
export type Inbound =
  | { type: "start"; callerId: string; scenario: ScenarioId | "surprise" }
  | { type: "prompt"; text: string }
  | { type: "interrupt"; heard: string }
  | { type: "dtmf"; digit: string }
  | { type: "spoken"; id: number }
  | { type: "hangup" }
  | { type: "answer" };

/** Game to browser (later: Twilio adapter). */
export type Outbound =
  | { type: "phase"; phase: Phase; level?: number; name?: string; voice?: Voice; callback?: boolean }
  | { type: "say"; id: number; voice: Voice; token: string; last: boolean; /** The next line may cut this one off. */ cut: boolean }
  | { type: "clear" }
  | { type: "line"; who: Speaker; text: string }
  | { type: "meter"; pressure: number; tactics: TacticId[] }
  | { type: "latency"; ms: number }
  | { type: "end" }
  | { type: "ring" }
  | { type: "result"; result: Result }
  | { type: "notice"; text: string };
