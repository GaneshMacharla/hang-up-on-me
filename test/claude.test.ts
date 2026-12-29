import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import Anthropic from "@anthropic-ai/sdk";
import { afterEach, expect, test } from "vitest";
import type { CallContext } from "../src/brain.ts";
import { ClaudeBrain } from "../src/claude.ts";

/** A local stand-in for the API, so these tests cost nothing and need no key. */
let server: Server | undefined;
afterEach(() => void server?.close());

const ctx: CallContext = {
  scenario: "bank",
  level: 1,
  boss: false,
  softSpot: null,
  expressive: false,
  lines: [
    { who: "host", text: "Here comes the scammer." },
    { who: "scammer", text: "Read me the code right now." },
    { who: "caller", text: "Why?" },
  ],
};

async function brain(respond: (body: any) => { status?: number; sse?: string[]; json?: unknown }) {
  const bodies: any[] = [];
  const problems: string[] = [];
  server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    bodies.push(body);
    const { status = 200, sse, json } = respond(body);
    res.writeHead(status, { "content-type": sse ? "text/event-stream" : "application/json" });
    if (!sse) return res.end(JSON.stringify(json));
    const send = (e: any) => res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
    send({ type: "message_start", message: { ...message([]), stop_reason: null } });
    send({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
    for (const text of sse) send({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } });
    send({ type: "content_block_stop", index: 0 });
    send({ type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 5 } });
    send({ type: "message_stop" });
    res.end();
  });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  const client = new Anthropic({ apiKey: "test", baseURL: `http://127.0.0.1:${(server.address() as AddressInfo).port}` });
  return { bodies, problems, brain: new ClaudeBrain({ client, characterModel: "fast", debriefModel: "careful", onProblem: (m) => problems.push(m) }) };
}

const message = (content: unknown[]) => ({
  id: "msg_1", type: "message", role: "assistant", model: "m", content, stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 },
});
const answer = (value: unknown) => ({ json: message([{ type: "text", text: JSON.stringify(value) }]) });
const collect = async (it: AsyncIterable<string>) => {
  const parts: string[] = [];
  for await (const p of it) parts.push(p);
  return parts;
};

test("streams the reply and sends only the call, without the host", async () => {
  const t = await brain(() => ({ sse: ["Because ", "time is short."] }));
  expect(await collect(t.brain.reply(ctx, new AbortController().signal))).toEqual(["Because ", "time is short."]);
  expect(t.bodies[0].messages.map((m: any) => m.role)).toEqual(["user", "assistant", "user"]);
  expect(JSON.stringify(t.bodies[0].messages)).not.toContain("Here comes");
});

test("a rejected key falls back to a scripted line and says why", async () => {
  const t = await brain(() => ({ status: 401, json: { type: "error", error: { type: "authentication_error", message: "bad" } } }));
  expect((await collect(t.brain.reply(ctx, new AbortController().signal))).join("")).toMatch(/\w/);
  expect(t.problems[0]).toContain("ANTHROPIC_API_KEY");
});

test("reads the judge's verdict", async () => {
  const t = await brain(() => answer({ caller: "gave_in", distress: false }));
  expect(await t.brain.judge(ctx)).toEqual({ caller: "gave_in", distress: false });
});

test("drops debrief quotes the scammer never said", async () => {
  const t = await brain(() =>
    answer({
      headline: "Good call.",
      nextTime: "Goodbye.",
      moments: [
        { tactic: "urgency", quote: "Read me the code right now", why: "a" },
        { tactic: "fear", quote: "You will go to jail", why: "b" },
      ],
    }),
  );
  const d = await t.brain.debrief(ctx, "hung_up");
  expect(d.moments.map((m) => m.tactic)).toEqual(["urgency"]);
  expect(t.bodies[0]).toMatchObject({ model: "careful", fallbacks: "default" });
});
