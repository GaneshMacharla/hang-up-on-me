import type { CallerState, Inbound, Outbound, ReplayLine, Result, TacticId, Voice } from "../src/types.ts";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const TACTIC_NAMES: Record<TacticId, string> = {
  authority: "Borrowed authority",
  urgency: "Rushing you",
  fear: "Frightening you",
  secrecy: "Keeping it secret",
  stay_on_line: "Keeping you on the line",
  sympathy: "Pulling at your heart",
  odd_payment: "Odd ways to pay",
  asks_for_code: "Asking for a code",
  fake_proof: "Fake proof",
};
const SPEAKER = { host: "Host", scammer: "Scammer", boss: "The boss", caller: "You" };

const callerId = (localStorage.callerId ||= crypto.randomUUID()) as string;

// ---------- sound ----------

let audio: AudioContext | undefined;
let ringLoop: number | undefined;

function ringOnce(): void {
  if (!audio) return;
  const gain = audio.createGain();
  gain.connect(audio.destination);
  const t = audio.currentTime;
  gain.gain.setValueAtTime(0.08, t);
  gain.gain.setValueAtTime(0.0001, t + 0.9);
  for (const hz of [440, 480]) {
    const osc = audio.createOscillator();
    osc.frequency.value = hz;
    osc.connect(gain);
    osc.start(t);
    osc.stop(t + 0.9);
  }
}

function setRinging(on: boolean): void {
  clearInterval(ringLoop);
  document.body.classList.toggle("ringing", on);
  if (on) {
    ringOnce();
    ringLoop = window.setInterval(ringOnce, 2200);
  }
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---------- speaking ----------

interface Chunk { id: number; voice: Voice; text: string; }

/** Speaks streamed text sentence by sentence and knows how much the caller has heard. */
class Mouth {
  private queue: Chunk[] = [];
  private current: { chunk: Chunk; at: number; watchdog: number } | null = null;
  private buffer = "";
  private heard = "";
  private lineId = 0;
  private lineDone = true;
  private cutId = 0;
  private idleCallbacks: (() => void)[] = [];
  private onSpoken: (id: number) => void;
  private onChunk: (chunk: Chunk) => void;

  constructor(onSpoken: (id: number) => void, onChunk: (chunk: Chunk) => void) {
    this.onSpoken = onSpoken;
    this.onChunk = onChunk;
  }

  get busy(): boolean {
    return Boolean(this.current || this.queue.length);
  }

  get lastId(): number {
    return this.lineId;
  }

  /** Everything being said now, used to recognise our own voice in the microphone. */
  get nowSaying(): string {
    return `${this.heard} ${this.current?.chunk.text ?? ""}`;
  }

  feed(id: number, voice: Voice, token: string, last: boolean): void {
    if (id === this.cutId) return; // words still arriving for a line we cut off
    if (id !== this.lineId) {
      this.lineId = id;
      this.buffer = "";
      this.lineDone = false;
      // Earlier lines may still be playing, so "heard" resets when this one starts.
    }
    this.buffer += token.replace(/\*/g, "");
    const parts = this.buffer.split(/(?<=[.!?])\s+/);
    this.buffer = last ? "" : (parts.pop() ?? "");
    for (const text of parts) if (text.trim()) this.queue.push({ id, voice, text });
    if (last) this.lineDone = true;
    this.pump();
  }

  /** Stops at once and returns the part of the current line that was heard. */
  stop(): string {
    const { current } = this;
    const heard = (this.heard + (current ? current.chunk.text.slice(0, current.at) : "")).trim();
    clearTimeout(current?.watchdog);
    this.cutId = this.lineId;
    this.lineDone = true;
    this.current = null;
    this.queue = [];
    this.buffer = "";
    this.heard = "";
    speechSynthesis.cancel();
    return heard;
  }

  whenIdle(done: () => void): void {
    if (this.busy) this.idleCallbacks.push(done);
    else done();
  }

  cancelIdle(): void {
    this.idleCallbacks = [];
  }

  private playingId = 0;

  private pump(): void {
    if (this.current) return;
    const chunk = this.queue.shift();
    if (!chunk) {
      if (this.lineDone) {
        if (this.playingId === this.lineId) this.onSpoken(this.lineId);
        for (const done of this.idleCallbacks.splice(0)) done();
      }
      return;
    }
    if (chunk.id !== this.playingId) {
      this.playingId = chunk.id;
      this.heard = "";
    }
    this.onChunk(chunk);
    const utterance = new SpeechSynthesisUtterance(chunk.text);
    const voice = pickVoice(chunk.voice);
    if (voice) utterance.voice = voice;
    utterance.lang = voice?.lang ?? "en-US";
    utterance.pitch = { host: 1.1, scammer: 0.9, boss: 0.6 }[chunk.voice];
    utterance.rate = { host: 1.05, scammer: 1.12, boss: 0.98 }[chunk.voice];
    const playing = { chunk, at: 0, watchdog: 0 };
    const next = () => {
      if (this.current !== playing) return;
      clearTimeout(playing.watchdog);
      this.heard += `${chunk.text} `;
      this.current = null;
      this.pump();
    };
    utterance.onboundary = (e) => (playing.at = e.charIndex);
    utterance.onend = next;
    utterance.onerror = next;
    // Some browsers have no voices, or drop the end event. The call must still move on.
    playing.watchdog = window.setTimeout(next, 2500 + chunk.text.length * 110);
    this.current = playing;
    speechSynthesis.speak(utterance);
  }
}

function pickVoice(role: Voice): SpeechSynthesisVoice | undefined {
  const english = speechSynthesis.getVoices().filter((v) => v.lang.startsWith("en"));
  if (role === "boss") return english.find((v) => v !== pickVoice("host") && v !== pickVoice("scammer")) ?? pickVoice("scammer");
  const wanted = role === "host" ? /female|zira|aria|jenny|samantha|sonia|heera|neerja/i : /\bmale\b|david|mark|guy|ryan|daniel|ravi|prabhat/i;
  return english.find((v) => wanted.test(v.name)) ?? english[role === "host" ? 0 : english.length - 1];
}

// ---------- listening ----------

const words = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? [];

/** True when the microphone is mostly hearing the speaker, not the person. */
function isEcho(heard: string, saying: string): boolean {
  const said = new Set(words(saying));
  const got = words(heard);
  return got.length > 0 && got.filter((w) => said.has(w)).length / got.length >= 0.7;
}
const BACKCHANNEL = /^(mm+|mhm|uh[- ]?huh|hmm+|um+|uh+|ah+|oh)$/i;

class Ears {
  private rec: any;
  private on = false;
  private finals = "";
  private flush = 0;
  private onInterim: (text: string) => void;
  private onFinal: (text: string) => void;
  private onStatus: (text: string) => void;

  constructor(onInterim: (t: string) => void, onFinal: (t: string) => void, onStatus: (t: string) => void) {
    this.onInterim = onInterim;
    this.onFinal = onFinal;
    this.onStatus = onStatus;
  }

  start(): void {
    const Recognition = (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition;
    if (!Recognition) return this.onStatus("This browser can't listen. Type instead, or use Chrome or Edge.");
    this.on = true;
    const rec = (this.rec = new Recognition());
    rec.lang = navigator.language.startsWith("en") ? navigator.language : "en-US";
    rec.continuous = true;
    rec.interimResults = true;
    rec.onstart = () => this.onStatus("Listening. You can talk over them.");
    rec.onresult = (e: any) => {
      let interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const text = e.results[i][0].transcript;
        if (e.results[i].isFinal) this.finals += ` ${text}`;
        else interim += text;
      }
      clearTimeout(this.flush);
      if (interim.trim()) this.onInterim(`${this.finals} ${interim}`.trim());
      if (!this.finals.trim()) return;
      // A short pause joins "I'll... call you back" into one turn.
      this.flush = window.setTimeout(() => {
        const text = this.finals.trim();
        this.finals = "";
        if (this.on && text) this.onFinal(text);
      }, interim.trim() ? 1200 : 450);
    };
    rec.onerror = (e: any) => {
      if (e.error === "no-speech" || e.error === "aborted") return;
      this.on = false;
      this.onStatus(
        e.error === "not-allowed" || e.error === "audio-capture"
          ? "The microphone is off. Allow it in the browser, or type instead."
          : "Speech recognition stopped working. Type instead.",
      );
    };
    rec.onend = () => {
      if (this.on) setTimeout(() => this.on && this.rec === rec && rec.start(), 150);
    };
    rec.start();
  }

  stop(): void {
    this.on = false;
    this.finals = "";
    clearTimeout(this.flush);
    this.rec?.abort();
    this.onStatus("");
  }
}

// ---------- the call ----------

let socket: WebSocket | null = null;
let phase: Extract<Outbound, { type: "phase" }>["phase"] = "idle";
let onLine = false;
let result: Result | null = null;
let awaitingCallback = false;
let clock = 0;
const names: Record<Voice, string> = { host: "Hang Up On Me", scammer: "", boss: "" };

const send = (event: Inbound) => {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(event));
};

const mouth = new Mouth(
  (id) => send({ type: "spoken", id }),
  (chunk) => {
    $("caption").textContent = chunk.text;
    $("caption").className = chunk.voice;
    $("name").textContent = names[chunk.voice];
  },
);

function interrupt(): void {
  if (!mouth.busy || phase === "wrapup" || phase === "callback") return;
  const id = mouth.lastId;
  send({ type: "interrupt", heard: mouth.stop() });
  send({ type: "spoken", id });
}

const ears = new Ears(
  (text) => {
    if (mouth.busy && words(text).length >= 2 && !isEcho(text, mouth.nowSaying)) interrupt();
  },
  (text) => {
    if (BACKCHANNEL.test(text) || (mouth.busy && isEcho(text, mouth.nowSaying))) return;
    talk(text);
  },
  (text) => ($("mic").textContent = text),
);

function talk(text: string): void {
  if (!onLine || (phase !== "intro" && phase !== "scam")) return;
  interrupt();
  send({ type: "prompt", text });
}

function toast(text: string): void {
  $("toast").textContent = text;
  $("toast").hidden = false;
  setTimeout(() => ($("toast").hidden = true), 7000);
}

function show(section: "setup" | "live" | "result"): void {
  for (const id of ["setup", "live", "result"]) $(id).hidden = id !== section;
  document.body.classList.toggle("oncall", section === "live");
  window.scrollTo(0, 0);
}

function setControls(): void {
  const talking = onLine && (phase === "intro" || phase === "scam");
  $<HTMLButtonElement>("hangup").disabled = !onLine;
  $<HTMLInputElement>("text").disabled = !talking;
  $<HTMLButtonElement>("send").disabled = !talking;
  for (const key of document.querySelectorAll<HTMLButtonElement>("#keys button")) {
    key.disabled = !(onLine && (phase === "intro" || (phase === "scam" && key.dataset.digit === "#")));
  }
}

function startClock(): void {
  const from = Date.now();
  clearInterval(clock);
  const tick = () => {
    const s = Math.floor((Date.now() - from) / 1000);
    $("clock").textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  };
  tick();
  clock = window.setInterval(tick, 500);
}

function connect(status: string): void {
  onLine = true;
  $("status").textContent = status;
  startClock();
  setControls();
}

function disconnect(status: string): void {
  onLine = false;
  mouth.cancelIdle();
  mouth.stop();
  ears.stop();
  clearInterval(clock);
  $("status").textContent = status;
  $("caption").textContent = "";
  setControls();
}

function maybeShowResult(): void {
  if (!result || onLine || awaitingCallback) return;
  render(result);
  result = null;
  socket?.close();
  socket = null;
}

function receive(event: Outbound): void {
  switch (event.type) {
    case "phase":
      phase = event.phase;
      if (event.name && event.voice) names[event.voice] = event.name;
      if (event.callback !== undefined) callbackChosen = event.callback;
      if (phase === "wrapup") ears.stop();
      setControls();
      break;
    case "say":
      if (onLine) mouth.feed(event.id, event.voice, event.token, event.last);
      break;
    case "clear":
      mouth.stop();
      break;
    case "line": {
      const li = document.createElement("li");
      li.className = event.who;
      const who = document.createElement("b");
      who.textContent = SPEAKER[event.who];
      li.append(who, event.text);
      $("log").append(li);
      $("log").scrollTop = $("log").scrollHeight;
      break;
    }
    case "meter":
      $("meter").setAttribute("aria-valuenow", String(event.pressure));
      ($("meter").firstElementChild as HTMLElement).style.width = `${event.pressure}%`;
      $("tactics").replaceChildren(
        ...event.tactics.map((t) => Object.assign(document.createElement("li"), { textContent: TACTIC_NAMES[t] })),
      );
      break;
    case "latency":
      $("speed").textContent = `Answered in ${(event.ms / 1000).toFixed(1)} s`;
      break;
    case "end":
      // The last words are still playing.
      mouth.whenIdle(() => {
        disconnect("Call ended");
        maybeShowResult();
      });
      break;
    case "ring":
      setRinging(true);
      $("status").textContent = "Incoming call";
      $("name").textContent = "Hang Up On Me";
      $("caption").textContent = "Your host is calling back with your score.";
      $("caption").className = "host";
      $("accept").hidden = false;
      $("hangup").querySelector("span")!.textContent = "Decline";
      $<HTMLButtonElement>("hangup").disabled = false;
      break;
    case "result":
      result = event.result;
      maybeShowResult();
      break;
    case "notice":
      toast(event.text);
      break;
  }
}

function render(r: Result): void {
  $("r-title").textContent = r.headline;
  const figures: [string, string][] = [];
  if (r.score !== null) figures.push([String(r.score), "out of 100"]);
  if (r.seconds) figures.push([`${Math.floor(r.seconds / 60)}:${String(r.seconds % 60).padStart(2, "0")}`, "with the scammer"]);
  if (r.best !== null) figures.push([String(r.best), "your best"]);
  $("r-figures").replaceChildren(
    ...figures.map(([value, label]) => {
      const div = document.createElement("div");
      const b = document.createElement("b");
      b.textContent = value;
      div.append(b, label);
      return div;
    }),
  );
  $("r-moments").replaceChildren(
    ...r.moments.map((m) => {
      const li = document.createElement("li");
      const q = document.createElement("q");
      q.textContent = m.quote;
      const span = document.createElement("span");
      span.textContent = `${TACTIC_NAMES[m.tactic]}. ${m.why}`;
      li.append(q, span);
      return li;
    }),
  );
  if (!r.moments.length) $("r-moments").textContent = "Nothing. You were gone before they could start.";
  $("r-next").textContent = r.nextTime;
  $("r-soft").hidden = !r.softSpot;
  if (r.softSpot) {
    const times = r.softSpot.calls === 1 ? "one call" : `${r.softSpot.calls} calls`;
    $("r-soft-text").textContent = `${TACTIC_NAMES[r.softSpot.tactic]}. It has moved you in ${times}, so harder scammers will come back to it.`;
  }
  $("r-replay").replaceChildren(...r.replay.map(replayLine));
  $("r-replaybox").hidden = !r.replay.length;
  $("again").textContent = r.nextLevel > 1 ? `Take a harder call (level ${r.nextLevel})` : "Take another call";
  localStorage.record = `Calls taken: ${r.calls}. Best score: ${r.best ?? "none yet"}.`;
  show("result");
  $("result").focus();
}

const STATES: Record<CallerState, string> = {
  resisting: "You pushed back",
  verifying: "You asked for proof",
  wavering: "This one got to you",
  gave_in: "This is where they had you",
  neutral: "",
};

function replayLine(line: ReplayLine): HTMLLIElement {
  const li = document.createElement("li");
  li.className = line.who;
  const who = document.createElement("b");
  who.textContent = SPEAKER[line.who];
  li.append(who, line.text);
  const notes = line.tactics.map((t) => TACTIC_NAMES[t]);
  if (line.state && STATES[line.state]) notes.push(STATES[line.state]);
  if (notes.length) {
    const note = document.createElement("small");
    note.textContent = notes.join(", ");
    if (line.state === "wavering" || line.state === "gave_in") note.className = "hit";
    li.append(note);
  }
  return li;
}

function hangUp(): void {
  if (awaitingCallback && !onLine) {
    awaitingCallback = false;
    setRinging(false);
    resetEnds();
    $("status").textContent = "Call declined";
    $("caption").textContent = "";
    setControls();
    return maybeShowResult();
  }
  if (!onLine) return;
  const duringScam = phase === "scam";
  const consented = duringScam && callbackChosen;
  send({ type: "hangup" });
  disconnect(duringScam ? "You hung up" : "Call ended");
  if (consented) {
    awaitingCallback = true;
    $("caption").textContent = "Well done. Wait for the callback.";
  } else if (phase === "intro") {
    socket?.close();
    socket = null;
    show("setup");
  } else maybeShowResult();
}

let callbackChosen = false;

function resetEnds(): void {
  $("accept").hidden = true;
  $("hangup").querySelector("span")!.textContent = "Hang up";
}

async function begin(): Promise<void> {
  audio ??= new AudioContext();
  void audio.resume();
  speechSynthesis.getVoices();
  result = null;
  awaitingCallback = false;
  callbackChosen = false;
  phase = "idle";
  $("log").replaceChildren();
  $("tactics").replaceChildren();
  $("speed").textContent = "";
  ($("meter").firstElementChild as HTMLElement).style.width = "0";
  $("coachbox").hidden = !$<HTMLInputElement>("coach").checked;
  $("name").textContent = "Hang Up On Me";
  $("status").textContent = "Connecting";
  $("clock").textContent = "0:00";
  show("live");

  const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/call`);
  socket = ws;
  ws.onmessage = (e) => ws === socket && receive(JSON.parse(e.data));
  ws.onclose = (e) => {
    if (ws !== socket) return; // we closed it ourselves
    socket = null;
    awaitingCallback = false;
    setRinging(false);
    resetEnds();
    disconnect("Disconnected");
    show("setup");
    toast(e.reason === "busy" ? "All lines are busy. Try again in a few minutes." : "The connection to the game dropped. Try again.");
  };
  setRinging(true);
  await Promise.all([wait(1300), new Promise((r) => ws.addEventListener("open", r, { once: true }))]);
  setRinging(false);
  if (ws !== socket) return;
  connect("On a call");
  const scenario = new FormData($<HTMLFormElement>("form")).get("scenario") as Extract<Inbound, { type: "start" }>["scenario"];
  send({ type: "start", callerId, scenario });
  ears.start();
}

$("form").addEventListener("submit", (e) => {
  e.preventDefault();
  if (!socket) void begin();
});
$("again").addEventListener("click", () => {
  show("setup");
  $("record").textContent = localStorage.record ?? "";
  $("name").textContent = "Your phone";
  $("status").textContent = "Ready";
});
$("hangup").addEventListener("click", hangUp);
$("accept").addEventListener("click", () => {
  awaitingCallback = false;
  setRinging(false);
  resetEnds();
  connect("On a call");
  send({ type: "answer" });
});
$("keys").addEventListener("click", (e) => {
  const digit = (e.target as HTMLElement).closest("button")?.dataset.digit;
  if (!digit) return;
  send({ type: "dtmf", digit });
});
$("typed").addEventListener("submit", (e) => {
  e.preventDefault();
  const input = $<HTMLInputElement>("text");
  const text = input.value.trim();
  input.value = "";
  if (text) talk(text);
});
$("record").textContent = localStorage.record ?? "";
setControls();
