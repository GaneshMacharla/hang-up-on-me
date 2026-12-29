import type { AddressInfo } from "node:net";
import fastifyWebsocket from "@fastify/websocket";
import Fastify, { type FastifyInstance } from "fastify";
import twilio from "twilio";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import WebSocket from "ws";
import { ScriptedBrain } from "../src/brain.ts";
import { MemoryStore } from "../src/store.ts";
import { registerPhone } from "../src/twilio.ts";

/** Plays the part of Twilio: signs requests, opens the relay socket and presses keys. */
const TOKEN = "test-token";
const DOMAIN = "calls.example.com";
const FROM = "+15555550123";
const sign = (url: string, params: Record<string, string> = {}) => twilio.getExpectedTwilioSignature(TOKEN, url, params);

let app: FastifyInstance;
let base: string;
let placed: { to: string; url: string }[];
let store: MemoryStore;

beforeEach(async () => {
  placed = [];
  store = new MemoryStore();
  app = Fastify();
  await app.register(fastifyWebsocket);
  registerPhone(app, {
    domain: DOMAIN, authToken: TOKEN, store, maxCalls: 5,
    makeBrain: () => new ScriptedBrain(5),
    placeCall: async (to, url) => void placed.push({ to, url }),
    log: () => {},
  });
  await app.listen({ port: 0, host: "127.0.0.1" });
  base = `127.0.0.1:${(app.server.address() as AddressInfo).port}`;
});
afterEach(() => app.close());

const post = (path: string, params: Record<string, string> = {}, signature = sign(`https://${DOMAIN}${path}`, params)) =>
  fetch(`http://${base}${path}`, { method: "POST", body: new URLSearchParams(params), headers: { "x-twilio-signature": signature } });

async function dial(setup: Record<string, unknown> = {}) {
  const ws = new WebSocket(`ws://${base}/twilio/relay`, { headers: { "x-twilio-signature": sign(`wss://${DOMAIN}/twilio/relay`) } });
  const got: any[] = [];
  ws.on("message", (d) => got.push(JSON.parse(d.toString())));
  await new Promise((r) => ws.once("open", r));
  const send = (m: unknown) => ws.send(JSON.stringify(m));
  send({ type: "setup", sessionId: "VX1", callSid: "CA1", from: FROM, direction: "inbound", ...setup });
  const spoken = (lang?: string) => got.filter((m) => m.type === "text" && (!lang || m.lang === lang)).map((m) => m.token).join("");
  return { ws, got, send, spoken };
}

test("unsigned and forged requests are refused", async () => {
  expect((await post("/twilio/voice", {}, "nope")).status).toBe(403);
  const ws = new WebSocket(`ws://${base}/twilio/relay`);
  expect(await new Promise((r) => ws.once("close", r))).toBe(1008);
});

test("the voice webhook gives each character a voice", async () => {
  const xml = await (await post("/twilio/voice", { From: FROM })).text();
  expect(xml).toContain(`url="wss://${DOMAIN}/twilio/relay"`);
  expect(xml.match(/<Language /g)).toHaveLength(3);
  expect(xml).toContain('dtmfDetection="true"');
  expect(xml).toContain('reportInputDuringAgentSpeech="any"');
});

test("a whole game: consent, scam, boss, hang up, callback, debrief", async () => {
  const c = await dial();
  await vi.waitFor(() => expect(c.spoken("en-US")).toContain("Press 1"));
  c.send({ type: "dtmf", digit: "1" });
  await vi.waitFor(() => expect(c.spoken("en-GB")).toMatch(/\w/));
  // Late news about the intro must not silence the scammer.
  c.send({ type: "interrupt", utteranceUntilInterrupt: "Welcome to Hang Up On Me.", durationUntilInterruptMs: 900 });
  for (const text of ["this is a scam", "I don't believe you", "no"]) {
    const before = c.got.length;
    c.send({ type: "prompt", voicePrompt: text, lang: "en-US", last: true });
    await vi.waitFor(() => expect(c.got.slice(before).some((m) => m.last && m.token === "" && m.lang)).toBe(true));
  }
  expect(c.spoken("en-AU")).toMatch(/\w/);
  c.ws.close();
  await vi.waitFor(() => expect(placed).toHaveLength(1), { timeout: 4000 });
  expect(placed[0]!.to).toBe(FROM);

  const url = new URL(placed[0]!.url);
  const xml = await (await post(url.pathname + url.search)).text();
  const game = url.searchParams.get("game")!;
  expect(xml).toContain(`<Parameter name="game" value="${game}"/>`);
  const back = await dial({ direction: "outbound-api", customParameters: { game } });
  await vi.waitFor(() => expect(back.spoken("en-US")).toMatch(/Hello again.*You scored \d+/));
  back.ws.close();

  const again = await (await post(url.pathname + url.search)).text();
  expect(again).toContain("<Hangup/>");
});

test("a withheld number plays without being asked about a callback, and is never rung", async () => {
  const c = await dial({ from: "anonymous" });
  await vi.waitFor(() => expect(c.spoken("en-GB")).toMatch(/\w/));
  expect(c.spoken("en-US")).not.toContain("call you back");
  c.ws.close();
  await new Promise((r) => setTimeout(r, 2800));
  expect(placed).toHaveLength(0);
});

test("phone numbers are never stored in the clear", async () => {
  const c = await dial();
  c.send({ type: "dtmf", digit: "2" });
  await vi.waitFor(() => expect(c.spoken("en-GB")).toMatch(/\w/));
  c.ws.close();
  const callers = () => [...(store as any).callers.keys()] as string[];
  await vi.waitFor(() => expect(callers()).toHaveLength(1));
  expect(callers()[0]).toMatch(/^[0-9a-f]{32}$/);
});
