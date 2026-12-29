import { type Brain, type CallContext, SILENCE, scriptedDebrief } from "./brain.ts";
import { maxTurns, redact, scoreCall, type Tally } from "./rules.ts";
import { SCENARIOS, SCENARIO_IDS, TACTICS, spotTactics } from "./scenarios.ts";
import { type CallerStore, softSpot } from "./store.ts";
import {
  type CallerState, type Inbound, isVillain, type Line, type Outbound, type Outcome, type Phase, type Result, type ScenarioId, type TacticId, type Voice,
} from "./types.ts";

export const INTRO =
  "Welcome to Hang Up On Me. This is practice. The next voice you hear is an AI playing a scammer, and you win by hanging up. Never say a real password, card number or code. Press the hash key at any time to stop.";
const ASK_CALLBACK = "Shall I call you back afterwards, to tell you how you did? Press 1 for yes, or 2 for no.";

/** For callers who talk over the welcome. Nobody meets the scammer without hearing that it's practice. */
export const REMINDER =
  `Before we start: this is only practice, and the scammer is an AI. Never say a real password, card number or code. Hang up to win, or press the hash key to stop. ${ASK_CALLBACK}`;

export interface SessionOptions {
  /** False when there is no number to call back, such as a withheld caller ID. */
  canCallBack?: boolean;
  expressive?: boolean;
}

const SILENCE_MS = 9_000;
const MAX_CALL_MS = 5 * 60_000;
const RING_DELAY_MS = 2_500;
/** Pushbacks before the first scammer hands over to the boss. */
const BOSS_AFTER = 2;

const plain = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const withoutCues = (s: string) => s.replace(/\[[^\]]*\]\s*/g, "");
const WANTS_OUT = /\b(stop|end|quit) (the|this) (game|practice|simulation)\b|\b(chest pain|heart attack|can'?t breathe|real emergency)\b/i;

/**
 * One practice call. Knows nothing about browsers or Twilio: it takes Inbound
 * events and emits Outbound ones, and an adapter translates at the edge.
 */
export class GameSession {
  private phase: Phase = "idle";
  private scenario: ScenarioId = "bank";
  private level = 1;
  private callerId = "";
  private wantsCallback = false;
  private introCut = false;
  private reminded = false;
  private connected = false;
  private finished = false;
  private disposed = false;

  private lines: Line[] = [];
  private tactics = new Set<TacticId>();
  private pressure = 0;
  private tally: Tally = { turns: 0, wavering: 0, resisting: 0 };
  private boss = false;
  private worked = new Set<TacticId>();
  private reads = new Map<Line, CallerState>();
  private weakness: TacticId | null = null;
  private silences = 0;
  private startedAt = 0;
  private result: Result | null = null;

  private sayId = 0;
  private speaking: { line: Line; abort: AbortController; streaming: boolean } | null = null;
  private silenceTimer: NodeJS.Timeout | undefined;
  private callTimer: NodeJS.Timeout | undefined;
  private ringTimer: NodeJS.Timeout | undefined;

  private brain: Brain;
  private store: CallerStore;
  private emit: (event: Outbound) => void;

  private options: SessionOptions;

  constructor(brain: Brain, store: CallerStore, emit: (event: Outbound) => void, options: SessionOptions = {}) {
    this.options = options;
    this.brain = brain;
    this.store = store;
    this.emit = (event) => {
      if (!this.disposed) emit(event);
    };
  }

  async handle(event: Inbound): Promise<void> {
    if (this.disposed) return;
    switch (event.type) {
      case "start":
        return this.start(event.callerId, event.scenario);
      case "prompt":
        return this.onPrompt(event.text);
      case "interrupt":
        return this.onInterrupt(event.heard);
      case "dtmf":
        return this.onDigit(event.digit);
      case "spoken":
        if (event.id === this.sayId) this.waitForCaller();
        return;
      case "hangup":
        return this.onHangup();
      case "answer":
        return this.onAnswer();
    }
  }

  dispose(): void {
    this.disposed = true;
    this.speaking?.abort.abort();
    clearTimeout(this.silenceTimer);
    clearTimeout(this.callTimer);
    clearTimeout(this.ringTimer);
  }

  private context(): CallContext {
    return {
      scenario: this.scenario,
      level: this.level,
      boss: this.boss,
      softSpot: this.weakness,
      expressive: this.options.expressive ?? false,
      lines: this.lines.map((l) => ({ ...l })),
    };
  }

  private setPhase(phase: Phase, extra: { level?: number; name?: string; voice?: Voice; callback?: boolean } = {}): void {
    this.phase = phase;
    this.emit({ type: "phase", phase, ...extra });
  }

  private async start(callerId: string, scenario: ScenarioId | "surprise"): Promise<void> {
    if (this.phase !== "idle") return;
    this.callerId = callerId;
    const record = this.store.get(callerId);
    this.level = record.level;
    this.weakness = softSpot(record)?.tactic ?? null;
    const unplayed = SCENARIO_IDS.filter((id) => id !== record.lastScenario);
    this.scenario = scenario === "surprise" ? unplayed[Math.floor(Math.random() * unplayed.length)]! : scenario;
    this.connected = true;
    this.setPhase("intro", { level: this.level });
    if (this.options.canCallBack === false) {
      await this.say("host", INTRO);
      return this.beginScam(false, false);
    }
    await this.say("host", `${INTRO} ${ASK_CALLBACK}`);
  }

  private async beginScam(callback: boolean, cutIntro = true): Promise<void> {
    if (this.phase !== "intro") return;
    this.wantsCallback = callback;
    if (cutIntro) this.hush();
    const { callerName, opening } = SCENARIOS[this.scenario];
    this.setPhase("scam", { level: this.level, name: callerName, voice: "scammer", callback });
    this.startedAt = Date.now();
    this.callTimer = setTimeout(() => void this.finish("outlasted"), MAX_CALL_MS);
    await this.say("host", callback ? "I'll call you back. Here comes the scammer." : "All right. Here comes the scammer.");
    if (!this.finished) await this.say("scammer", opening, true);
  }

  private async remind(): Promise<void> {
    this.reminded = true;
    this.hush();
    await this.say("host", REMINDER);
  }

  private async onPrompt(raw: string): Promise<void> {
    const { text, disclosed } = redact(raw.trim().slice(0, 400));
    if (!text) return;
    if (this.phase === "intro") {
      const no = /\b(no|nope|nah|two|2|don'?t)\b/i.test(text);
      const yes = !no && /\b(yes|yeah|yep|sure|one|1|please|ok(ay)?)\b/i.test(text);
      if (!this.reminded && (this.introCut || !(yes || no))) return this.remind();
      return this.beginScam(yes);
    }
    if (this.phase !== "scam" || this.finished) return;

    clearTimeout(this.silenceTimer);
    this.silences = 0;
    this.hush();
    const provoked = this.lines.findLast((l) => isVillain(l.who));
    const line: Line = { who: "caller", text };
    this.lines.push(line);
    this.emit({ type: "line", who: "caller", text });
    this.tally.turns++;

    if (WANTS_OUT.test(text)) return this.finish("stopped");
    if (disclosed) {
      this.read(line, "gave_in", provoked);
      return this.finish("caught");
    }
    const judging = this.judge(line, provoked);
    if (this.tally.turns >= maxTurns(this.level)) {
      await judging;
      return this.finish("outlasted");
    }
    await Promise.all([judging, this.scammerReplies()]);
  }

  /** Remembers how the caller took a line, and which tricks were in play if it moved them. */
  private read(line: Line, state: CallerState, provoked: Line | undefined): void {
    this.reads.set(line, state);
    if (provoked && (state === "wavering" || state === "gave_in")) for (const t of spotTactics(provoked.text)) this.worked.add(t);
  }

  private async judge(line: Line, provoked: Line | undefined): Promise<void> {
    const { caller, distress } = await this.brain.judge(this.context());
    if (this.finished) return;
    if (distress) return this.finish("stopped");
    this.read(line, caller, provoked);
    if (caller === "gave_in") return this.finish("caught");
    if (caller === "wavering") this.tally.wavering++;
    if (caller === "resisting" || caller === "verifying") {
      this.tally.resisting++;
      this.raisePressure(-8);
    }
  }

  private async scammerReplies(): Promise<void> {
    if (!this.boss && this.tally.resisting >= BOSS_AFTER) {
      const { boss } = SCENARIOS[this.scenario];
      if (!(await this.say("scammer", boss.handoff))) return;
      this.boss = true;
      this.setPhase("scam", { name: boss.callerName, voice: "boss" });
      await this.say("boss", boss.opening, true);
      return;
    }
    const asked = Date.now();
    let first = true;
    await this.say(this.boss ? "boss" : "scammer", async function* (this: GameSession, signal: AbortSignal) {
      for await (const token of this.brain.reply(this.context(), signal)) {
        if (first) this.emit({ type: "latency", ms: Date.now() - asked });
        first = false;
        yield token;
      }
    }.bind(this), true);
  }

  private onInterrupt(heard: string): void {
    const now = this.speaking;
    if (!now || this.phase === "wrapup" || this.phase === "callback") return;
    // The character should only remember the words the caller actually heard.
    if (heard) {
      // Late news about an earlier line must not cut off the one that replaced it.
      if (!plain(now.line.text).startsWith(plain(withoutCues(heard)))) return;
      now.line.text = `${withoutCues(heard).trim().replace(/[.,!?]+$/, "")}...`;
    }
    if (this.phase === "intro" && !(heard && plain(now.line.text).includes("call you back"))) this.introCut = true;
    this.hush();
    // A cough can interrupt without any words following it.
    this.waitForCaller();
  }

  private async onDigit(digit: string): Promise<void> {
    if (this.phase === "intro" && (digit === "1" || digit === "2")) return this.beginScam(digit === "1");
    if (digit === "#" && (this.phase === "intro" || this.phase === "scam")) return this.finish("stopped");
  }

  private async onHangup(): Promise<void> {
    if (!this.connected) return;
    this.connected = false;
    this.hush();
    clearTimeout(this.silenceTimer);
    if (this.phase === "scam") return this.finish("hung_up");
    this.setPhase("over");
  }

  private waitForCaller(): void {
    clearTimeout(this.silenceTimer);
    if (this.phase !== "intro" && this.phase !== "scam") return;
    this.silenceTimer = setTimeout(() => void this.onSilence(), SILENCE_MS);
  }

  private async onSilence(): Promise<void> {
    if (this.phase === "intro") return this.introCut && !this.reminded ? this.remind() : this.beginScam(false);
    if (this.phase !== "scam" || this.finished) return;
    if (++this.silences > 2) return this.finish("outlasted");
    this.lines.push({ who: "caller", text: SILENCE });
    await this.scammerReplies();
  }

  private raisePressure(by: number): void {
    this.pressure = Math.max(0, Math.min(100, this.pressure + by));
    this.emit({ type: "meter", pressure: this.pressure, tactics: [...this.tactics] });
  }

  private noteTactics(text: string): void {
    const found = spotTactics(text);
    const fresh = found.filter((t) => !this.tactics.has(t));
    for (const t of fresh) this.tactics.add(t);
    this.raisePressure(5 + 10 * fresh.length + 2 * (found.length - fresh.length));
  }

  /** Stops whatever is being said, on both ends. */
  private hush(): void {
    this.speaking?.abort.abort();
    this.speaking = null;
    this.emit({ type: "clear" });
  }

  private async say(voice: Voice, words: string | ((signal: AbortSignal) => AsyncIterable<string>), cut = false): Promise<boolean> {
    clearTimeout(this.silenceTimer);
    const id = ++this.sayId;
    const line: Line = { who: voice, text: "" };
    const now = { line, abort: new AbortController(), streaming: true };
    this.speaking = now;

    if (typeof words === "string") {
      line.text = words;
      this.lines.push(line);
      this.emit({ type: "say", id, voice, token: words, last: false, cut });
    } else {
      for await (const token of words(now.abort.signal)) {
        if (now.abort.signal.aborted) break;
        if (!line.text) this.lines.push(line);
        line.text += token;
        this.emit({ type: "say", id, voice, token, last: false, cut });
      }
    }
    now.streaming = false;
    if (!now.abort.signal.aborted) this.emit({ type: "say", id, voice, token: "", last: true, cut });
    if (!line.text) return false;
    line.text = withoutCues(line.text);
    this.emit({ type: "line", who: voice, text: line.text });
    if (isVillain(voice) && !this.finished) this.noteTactics(line.text);
    return !now.abort.signal.aborted;
  }

  private async finish(outcome: Outcome): Promise<void> {
    if (this.finished) return;
    this.finished = true;
    clearTimeout(this.callTimer);
    clearTimeout(this.silenceTimer);
    this.hush();
    const seconds = this.startedAt ? Math.round((Date.now() - this.startedAt) / 1000) : 0;
    const context = this.context();
    const pending = this.settle(context, outcome, seconds);

    if (outcome === "hung_up") {
      this.setPhase("over");
      this.result = await pending;
      this.emit({ type: "result", result: this.result });
      if (this.wantsCallback) this.ringTimer = setTimeout(() => this.emit({ type: "ring" }), RING_DELAY_MS);
      return;
    }

    this.setPhase("wrapup");
    if (outcome === "outlasted") await this.say(this.boss ? "boss" : "scammer", this.boss ? BOSS_GIVES_UP : SCENARIOS[this.scenario].giveUp);
    await this.say("host", BRIDGE[outcome]);
    this.result = await pending;
    if (this.connected) {
      await this.say("host", spokenDebrief(this.result));
      this.emit({ type: "end" });
    }
    this.emit({ type: "result", result: this.result });
  }

  private async settle(context: CallContext, outcome: Outcome, seconds: number): Promise<Result> {
    const score = scoreCall(outcome, this.tally);
    const [record, debrief] = await Promise.all([
      this.store.record(this.callerId, { score, scenario: this.scenario, worked: [...this.worked] }).catch(() => this.store.get(this.callerId)),
      this.brain.debrief(context, outcome).catch(() => scriptedDebrief(context, outcome)),
    ]);
    const replay = this.lines
      .filter((l) => l.who !== "host" && l.text !== SILENCE)
      .map((l) => ({ ...l, tactics: isVillain(l.who) ? spotTactics(l.text) : [], state: this.reads.get(l) ?? null }));
    return { ...debrief, replay, softSpot: softSpot(record), outcome, score, seconds, best: record.best, calls: record.calls, nextLevel: record.level };
  }

  private async onAnswer(): Promise<void> {
    if (!this.result || this.phase !== "over" || !this.wantsCallback) return;
    this.wantsCallback = false;
    this.connected = true;
    this.setPhase("callback");
    await this.say("host", `Hello again. It's the host from Hang Up On Me, and I'm not selling anything. ${spokenDebrief(this.result)}`);
    this.emit({ type: "end" });
  }
}

const BOSS_GIVES_UP = "Fine. You had your chance. We're finished here.";

const BRIDGE: Record<Exclude<Outcome, "hung_up">, string> = {
  caught: "Stop there. This is the host. Nothing has happened, and no money has moved. That was the moment a real scammer waits for.",
  outlasted: "This is the host. The scammer has given up.",
  stopped: "This is the host. The scammer is gone, and the game is over. If something is really wrong, please hang up and call someone you trust.",
};

export function spokenDebrief(r: Result): string {
  const parts = [r.headline];
  if (r.score !== null) parts.push(`You scored ${r.score} out of 100.`);
  for (const m of r.moments.slice(0, 2)) parts.push(`They said: ${m.quote} That's called ${TACTICS[m.tactic].name.toLowerCase()}. ${m.why}`);
  if (r.softSpot && r.softSpot.calls > 1) parts.push(`Across your calls, the trick that moves you most is ${TACTICS[r.softSpot.tactic].name.toLowerCase()}. Watch for that one.`);
  parts.push(`Next time, you could say: ${r.nextTime} Then hang up.`);
  return parts.join(" ");
}

