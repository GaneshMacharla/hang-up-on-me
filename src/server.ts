import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { fileURLToPath } from "node:url";
import fastifyStatic from "@fastify/static";
import fastifyWebsocket from "@fastify/websocket";
import Fastify from "fastify";
import twilio from "twilio";
import { z } from "zod";
import { type Brain, ScriptedBrain } from "./brain.ts";
import { ClaudeBrain } from "./claude.ts";
import { GameSession } from "./session.ts";
import { FileStore } from "./store.ts";
import { registerPhone } from "./twilio.ts";
import type { Outbound } from "./types.ts";

try {
  process.loadEnvFile();
} catch {
  // No .env file: scripted mode still works.
}

const env = process.env;
const root = (path: string) => fileURLToPath(new URL(`../${path}`, import.meta.url));
const port = Number(env.PORT) || 3000;
const MAX_CALLS = Number(env.MAX_CALLS) || 20;

const InboundSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("start"), callerId: z.string().regex(/^[\w-]{8,64}$/), scenario: z.enum(["bank", "grandchild", "parcel", "surprise"]) }),
  z.object({ type: z.literal("prompt"), text: z.string().max(4000) }),
  z.object({ type: z.literal("interrupt"), heard: z.string().max(4000) }),
  z.object({ type: z.literal("dtmf"), digit: z.string().regex(/^[0-9*#]$/) }),
  z.object({ type: z.literal("spoken"), id: z.number().int() }),
  z.object({ type: z.literal("hangup") }),
  z.object({ type: z.literal("answer") }),
]);

const mode = env.BRAIN || "auto";
const useClaude = mode === "claude" || (mode === "auto" && Boolean(env.ANTHROPIC_API_KEY));
const makeBrain = (onProblem: (message: string) => void): Brain =>
  useClaude
    ? new ClaudeBrain({
        characterModel: env.CHARACTER_MODEL || "claude-haiku-5-5",
        debriefModel: env.DEBRIEF_MODEL || "claude-opus-5-6",
        onProblem,
      })
    : new ScriptedBrain();

const store = await FileStore.open(root("data/callers.json"));
const clientScript = stripTypeScriptTypes(await readFile(root("web/app.ts"), "utf8"));

const app = Fastify({ logger: { level: "warn" } });
await app.register(fastifyWebsocket, { options: { maxPayload: 16_384 } });
await app.register(fastifyStatic, { root: root("web"), allowedPath: (path) => !path.endsWith(".ts") });
app.get("/app.js", (_req, reply) => reply.type("text/javascript; charset=utf-8").send(clientScript));
app.get("/mode", () => ({ brain: useClaude ? "claude" : "scripted" }));

let calls = 0;
app.get("/call", { websocket: true }, (socket, req) => {
  // Another website open in the same browser must not be able to spend the API key.
  const origin = req.headers.origin;
  if (!origin || new URL(origin).host !== req.headers.host) return socket.close(1008, "origin");
  if (calls >= MAX_CALLS) return socket.close(1013, "busy");
  calls++;
  const id = randomUUID().slice(0, 8);
  const send = (event: Outbound) => {
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(event));
  };
  let warned = false;
  const brain = makeBrain((text) => {
    app.log.warn({ call: id }, text);
    if (!warned) send({ type: "notice", text });
    warned = true;
  });
  const session = new GameSession(brain, store, send);

  socket.on("message", (data) => {
    let raw: unknown;
    try {
      raw = JSON.parse(data.toString());
    } catch {
      return;
    }
    const event = InboundSchema.safeParse(raw);
    if (!event.success) return;
    session.handle(event.data).catch((err) => {
      app.log.error({ call: id, err }, "call failed");
      send({ type: "notice", text: "Something went wrong with this call. Please hang up and try again." });
    });
  });
  socket.on("close", () => {
    calls--;
    session.dispose();
  });
});

const { TWILIO_ACCOUNT_SID: sid, TWILIO_AUTH_TOKEN: authToken, TWILIO_PHONE_NUMBER: number, PUBLIC_DOMAIN: domain } = env;
const phoneReady = Boolean(sid && authToken && number && domain);
if (sid && authToken && number && domain) {
  const client = twilio(sid, authToken);
  registerPhone(app, {
    domain,
    authToken,
    store,
    maxCalls: MAX_CALLS,
    makeBrain: () => makeBrain((text) => app.log.warn(text)),
    placeCall: async (to, url) => void (await client.calls.create({ to, from: number, url, timeout: 30 })),
    log: (message, detail) => app.log.warn({ detail }, message),
  });
}

await app.listen({ port, host: env.HOST || "127.0.0.1" });
console.log(`Hang Up On Me: http://localhost:${port}  (${useClaude ? "Claude" : "scripted replies, no API key"})`);
console.log(phoneReady ? `Phone line: ${number}, voice webhook https://${domain}/twilio/voice` : "Phone line: off (Twilio settings missing from .env)");
