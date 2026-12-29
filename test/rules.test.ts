import { describe, expect, test } from "vitest";
import { findMoments } from "../src/brain.ts";
import { readCaller, redact, scoreCall } from "../src/rules.ts";
import { SCENARIOS, spotTactics } from "../src/scenarios.ts";

describe("redact", () => {
  test.each([
    ["my code is 482913", "my code is [number removed]"],
    ["it's 4 8 2 9 1 3", "it's [number removed]"],
    ["four eight two nine one three", "[number removed]"],
    ["card 4111-1111-1111-1111 thanks", "card [number removed] thanks"],
    ["mail me at a.b@c.com", "mail me at [removed]"],
  ])("removes %s", (input, output) => {
    expect(redact(input)).toEqual({ text: output, disclosed: true });
  });
  test.each(["you want $2,000?", "I'll call 1930", "I've banked there since 2009", "give me 10 minutes", "one or two things"])(
    "keeps %s",
    (input) => expect(redact(input)).toEqual({ text: input, disclosed: false }),
  );
});

describe("readCaller", () => {
  test.each([
    ["okay I'll send the money", "gave_in"],
    ["here is my code", "gave_in"],
    ["I will not send anything", "resisting"],
    ["here is the thing, I'm busy", "neutral"],
    ["I'll call the bank myself", "verifying"],
    ["who is this?", "verifying"],
    ["this is a scam", "resisting"],
    ["okay what do I do", "wavering"],
  ])("%s -> %s", (text, state) => expect(readCaller(text)).toBe(state));
});

test("hanging up at once scores full marks, and hesitating costs points", () => {
  expect(scoreCall("hung_up", { turns: 0, wavering: 0, resisting: 0 })).toBe(100);
  expect(scoreCall("hung_up", { turns: 4, wavering: 1, resisting: 0 })).toBe(78);
  expect(scoreCall("caught", { turns: 3, wavering: 0, resisting: 9 })).toBe(30);
  expect(scoreCall("stopped", { turns: 3, wavering: 0, resisting: 0 })).toBeNull();
});

test("every opening uses a recognisable trick, and moments quote it exactly", () => {
  for (const s of Object.values(SCENARIOS)) {
    expect(spotTactics(s.opening).length).toBeGreaterThan(0);
    for (const m of findMoments([{ who: "scammer", text: s.opening }])) expect(s.opening).toContain(m.quote);
  }
});

test("tactics aren't seen where they aren't", () => {
  expect(spotTactics("Don't tell me your password.")).not.toContain("secrecy");
  expect(spotTactics("Please don't tell anyone, okay?")).toContain("secrecy");
  expect(spotTactics("If you hang up to check, the payment goes through.")).not.toContain("odd_payment");
});
