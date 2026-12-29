import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ScriptedBrain } from "../src/brain.ts";
import { GameSession } from "../src/session.ts";
import { MemoryStore } from "../src/store.ts";
import type { Inbound, Outbound } from "../src/types.ts";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

function call(store = new MemoryStore()) {
  const out: Outbound[] = [];
  const session = new GameSession(new ScriptedBrain(), store, (e) => out.push(e));
  const send = async (event: Inbound) => {
    const done = session.handle(event);
    await vi.advanceTimersByTimeAsync(1000);
    await done;
  };
  return {
    out, send, store, session,
    begin: async (digit = "2") => {
      await send({ type: "start", callerId: "caller-0001", scenario: "bank" });
      await send({ type: "dtmf", digit });
    },
    of: <T extends Outbound["type"]>(type: T) => out.filter((e): e is Extract<Outbound, { type: T }> => e.type === type),
  };
}

test("hanging up wins, rings back once, and the debrief is spoken", async () => {
  const c = call();
  await c.begin("1");
  await c.send({ type: "prompt", text: "I'll call the bank myself" });
  await c.send({ type: "hangup" });
  expect(c.of("result")[0]!.result).toMatchObject({ outcome: "hung_up", score: 100, nextLevel: 2 });
  expect(c.of("ring")).toHaveLength(0);
  await vi.advanceTimersByTimeAsync(2500);
  expect(c.of("ring")).toHaveLength(1);
  await c.send({ type: "answer" });
  await c.send({ type: "answer" });
  expect(c.of("line").filter((l) => l.text.startsWith("Hello again"))).toHaveLength(1);
  expect(c.of("end")).toHaveLength(1);
});

test("no callback without consent", async () => {
  const c = call();
  await c.begin("2");
  await c.send({ type: "hangup" });
  await vi.advanceTimersByTimeAsync(10_000);
  expect(c.of("ring")).toHaveLength(0);
  await c.send({ type: "answer" });
  expect(c.of("phase").at(-1)!.phase).toBe("over");
});

test("reading out a code is caught and the digits never leave redaction", async () => {
  const c = call();
  await c.begin();
  await c.send({ type: "prompt", text: "it says 482913" });
  expect(c.of("result")[0]!.result.outcome).toBe("caught");
  expect(JSON.stringify(c.out)).not.toContain("482913");
  expect(c.of("end")).toHaveLength(1);
});

test("agreeing to pay is caught before the scammer replies", async () => {
  const c = call();
  await c.begin();
  await c.send({ type: "prompt", text: "okay I'll transfer it" });
  expect(c.of("line").filter((l) => l.who === "scammer")).toHaveLength(1);
  expect(c.of("result")[0]!.result.outcome).toBe("caught");
});

test("a new caller line replaces a reply that is still pending", async () => {
  const c = call();
  await c.begin();
  const first = c.session.handle({ type: "prompt", text: "hmm" });
  await vi.advanceTimersByTimeAsync(100);
  await c.send({ type: "prompt", text: "who is this" });
  await first;
  expect(c.of("line").filter((l) => l.who === "scammer")).toHaveLength(2);
});

test("silence gets two nudges, then the scammer quits", async () => {
  const c = call();
  await c.begin();
  for (let i = 0; i < 3; i++) {
    await c.send({ type: "spoken", id: c.of("say").at(-1)!.id });
    await vi.advanceTimersByTimeAsync(10_000);
  }
  expect(c.of("result")[0]!.result.outcome).toBe("outlasted");
});

test("the hash key stops the game without touching the record", async () => {
  const c = call();
  await c.begin();
  await c.send({ type: "dtmf", digit: "#" });
  expect(c.of("result")[0]!.result).toMatchObject({ outcome: "stopped", score: null, calls: 0 });
});

test("a long call ends by itself", async () => {
  const c = call();
  await c.begin();
  for (let i = 0; i < 8; i++) await c.send({ type: "prompt", text: "tell me about the weather" });
  expect(c.of("result")[0]!.result.outcome).toBe("outlasted");
  expect(new Set(c.of("line").map((l) => l.text)).size).toBeGreaterThan(8);
});

test("after two pushbacks the boss takes over in another voice", async () => {
  const c = call();
  await c.begin();
  for (const text of ["this is a scam", "I don't believe you", "no"]) await c.send({ type: "prompt", text });
  expect(c.of("line").filter((l) => l.who === "boss")).toHaveLength(1);
  await c.send({ type: "prompt", text: "hmm" });
  const boss = c.of("line").filter((l) => l.who === "boss").map((l) => l.text);
  expect(new Set(boss).size).toBe(2);
});

test("remembers the trick that worked, and marks it in the replay", async () => {
  const store = new MemoryStore();
  const c = call(store);
  await c.begin();
  await c.send({ type: "prompt", text: "okay what do I do" });
  await c.send({ type: "hangup" });
  const { replay, softSpot } = c.of("result")[0]!.result;
  expect(replay.find((l) => l.who === "caller")!.state).toBe("wavering");
  expect(softSpot).toMatchObject({ calls: 1 });
  expect(store.get("caller-0001").weak[softSpot!.tactic]).toBe(1);
  expect(store.get("caller-0001").lastScenario).toBe("bank");
});

test("news of an old line being cut off doesn't silence the new one", async () => {
  const c = call();
  await c.begin();
  const clears = c.of("clear").length;
  await c.send({ type: "interrupt", heard: "Welcome to Hang Up" });
  expect(c.of("clear")).toHaveLength(clears);
  await c.send({ type: "interrupt", heard: "Good afternoon, this is" });
  expect(c.of("clear")).toHaveLength(clears + 1);
});

test("saying hello over the welcome doesn't skip the practice notice", async () => {
  const c = call();
  await c.send({ type: "start", callerId: "caller-0001", scenario: "bank" });
  await c.send({ type: "interrupt", heard: "Welcome to Hang" });
  await c.send({ type: "prompt", text: "Yes, hello?" });
  expect(c.of("line").filter((l) => l.who === "scammer")).toHaveLength(0);
  expect(c.of("line").at(-1)!.text).toMatch(/only practice, and the scammer is an AI/);
  await c.send({ type: "prompt", text: "no, please don't" });
  expect(c.of("line").filter((l) => l.who === "scammer")).toHaveLength(1);
  expect(c.of("phase").at(-1)).toMatchObject({ phase: "scam", callback: false });
});

test("a cough over the welcome, then silence, still gets the notice once", async () => {
  const c = call();
  await c.send({ type: "start", callerId: "caller-0001", scenario: "bank" });
  await c.send({ type: "interrupt", heard: "" });
  await vi.advanceTimersByTimeAsync(10_000);
  expect(c.of("line").at(-1)!.text).toMatch(/only practice/);
  await c.send({ type: "spoken", id: c.of("say").at(-1)!.id });
  await vi.advanceTimersByTimeAsync(10_000);
  expect(c.of("line").filter((l) => l.who === "scammer")).toHaveLength(1);
});
