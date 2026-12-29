import { createHmac, randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import twilio from "twilio";
import type { WebSocket } from "ws";
import { z } from "zod";
import type { Brain } from "./brain.ts";
import { GameSession } from "./session.ts";
import type { CallerStore } from "./store.ts";
import type { Outbound, Voice } from "./types.ts";

/**
 * The phone line. Turns ConversationRelay messages into game events and back.
 *
 * Each character is a <Language> with its own voice. `lang` on a text message
 * picks the voice for that reply, which is how three people share one call.
 */
export const VOICES: Record<Voice, { code: string; voice: string }> = {
  host: { code: "en-US", voice: "UgBBYS2sOqTuMpoF3BR0-v4" },
  scammer: { code: "en-GB", voice: "Fahco4VZzobUeiPqni1S-v4" },
  boss: { code: "en-AU", voice: "9Ft9sm9dzvprPILZmLJl-v4" },
};

export interface PhoneOptions {
  /** Public host name, without https://. */
  domain: string;
  authToken: string;
  makeBrain: () => Brain;
  store: CallerStore;
  /** Rings `to` and runs the TwiML at `url` when they pick up. */
  placeCall: (to: string, url: string) => Promise<void>;
  log: (message: string, detail?: unknown) => void;
  maxCalls: number;
}

const RelayMessage = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("setup"),
    callSid: z.string(),
    from: z.string().optional(),
    customParameters: z.record(z.string(), z.string()).optional(),
  }),
  z.object({ type: z.literal("prompt"), voicePrompt: z.string(), last: z.boolean().optional() }),
  z.object({ type: z.literal("interrupt"), utteranceUntilInterrupt: z.string().optional() }),
  z.object({ type: z.literal("dtmf"), digit: z.string() }),
  z.object({ type: z.literal("error"), description: z.string().optional() }),
]);

const PHONE_NUMBER = /^\+[1-9]\d{7,14}$/;
/** Roughly how long a voice takes per character. Twilio doesn't document an event for "finished speaking". */
const MS_PER_CHAR = 62;
const END_MARGIN_MS = 1_500;
const KEEP_FOR_CALLBACK_MS = 5 * 60_000;
const CALLBACKS_PER_HOUR = 20;

function relayTwiml(domain: string, parameters: Record<string, string>): string {
  const response = new twilio.twiml.VoiceResponse();
  const relay = response.connect({ action: `https://${domain}/twilio/ended` }).conversationRelay({
    url: `wss://${domain}/twilio/relay`,
    language: VOICES.host.code,
    ttsProvider: "ElevenLabs",
    voice: VOICES.host.voice,
    interruptible: "any",
    dtmfDetection: true,
  });
  for (const { code, voice } of Object.values(VOICES)) relay.language({ code, ttsProvider: "ElevenLabs", voice });
  for (const [name, value] of Object.entries(parameters)) relay.parameter({ name, value });
  // Newer attributes than the SDK's types cover. They make the line tolerate "mm-hm" and speaker echo.
  // Without reportInputDuringAgentSpeech, Twilio drops keys pressed while a character is talking.
  return response
    .toString()
    .replace("<ConversationRelay ", '<ConversationRelay turnDetection="true" reportInputDuringAgentSpeech="any" ignoreBackchannel="true" echoPromptFiltering="true" ');
}

/** One game, which may span two calls: the practice call and the callback. */
class PhoneGame {
  readonly token: string = randomUUID();
  readonly session: GameSession;
  private socket: WebSocket | null = null;
  private quietAt = 0;
  private open = false;
  private spokenTimer: NodeJS.Timeout | undefined;
  private endTimer: NodeJS.Timeout | undefined;

  constructor(options: PhoneOptions, canCallBack: boolean, onRing: () => void) {
    this.session = new GameSession(
      options.makeBrain(),
      options.store,
      (event) => (event.type === "ring" ? onRing() : this.deliver(event)),
      { canCallBack, expressive: true },
    );
  }

  attach(socket: WebSocket): void {
    this.socket = socket;
    this.quietAt = Date.now();
    this.open = false;
  }

  detach(): void {
    this.socket = null;
    clearTimeout(this.spokenTimer);
    clearTimeout(this.endTimer);
  }

  private send(message: Record<string, unknown>): void {
    if (this.socket?.readyState === 1) this.socket.send(JSON.stringify(message));
  }

  private deliver(event: Outbound): void {
    if (event.type === "clear") {
      // Close the unfinished reply, so the next one is free to use another voice.
      if (this.open) this.send({ type: "text", token: "", last: true });
      this.open = false;
      this.quietAt = Date.now();
      clearTimeout(this.spokenTimer);
    } else if (event.type === "say") {
      this.open = !event.last;
      this.quietAt = Math.max(this.quietAt, Date.now()) + event.token.length * MS_PER_CHAR;
      this.send({ type: "text", token: event.token.replace(/\*/g, ""), last: event.last, lang: VOICES[event.voice].code, preemptible: event.cut });
      clearTimeout(this.spokenTimer);
      if (event.last) {
        this.spokenTimer = setTimeout(() => void this.session.handle({ type: "spoken", id: event.id }), this.quietAt - Date.now());
      }
    } else if (event.type === "end") {
      this.endTimer = setTimeout(() => this.send({ type: "end" }), this.quietAt - Date.now() + END_MARGIN_MS);
    }
  }
}

export function registerPhone(app: FastifyInstance, options: PhoneOptions): void {
  const { domain, authToken, log } = options;
  const waiting = new Map<string, PhoneGame>();
  const recentCallbacks = new Map<string, number[]>();
  let live = 0;

  // Numbers are only ever stored as a keyed hash.
  const callerId = (number: string) => createHmac("sha256", authToken).update(number).digest("hex").slice(0, 32);

  const signed = (req: FastifyRequest, urls: string[], params: Record<string, string>) => {
    const signature = req.headers["x-twilio-signature"];
    return typeof signature === "string" && urls.some((url) => twilio.validateRequest(authToken, signature, url, params));
  };

  const mayCallBack = (number: string) => {
    const recent = (recentCallbacks.get(number) ?? []).filter((at) => Date.now() - at < 3_600_000);
    if (recent.length >= CALLBACKS_PER_HOUR) return false;
    recentCallbacks.set(number, [...recent, Date.now()]);
    return true;
  };

  app.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string", bodyLimit: 32_768 }, (_req, body, done) =>
    done(null, Object.fromEntries(new URLSearchParams(body as string))),
  );

  const webhook = (path: string, answer: (body: Record<string, string>, query: Record<string, string>) => string) =>
    app.post(path, (req, reply) => {
      const body = (req.body ?? {}) as Record<string, string>;
      if (!signed(req, [`https://${domain}${req.url}`], body)) return reply.code(403).send();
      return reply.type("text/xml").send(answer(body, req.query as Record<string, string>));
    });

  webhook("/twilio/voice", () => {
    if (live < options.maxCalls) return relayTwiml(domain, {});
    const busy = new twilio.twiml.VoiceResponse();
    busy.say("All our scammers are busy right now. Please call back in a few minutes.");
    return busy.toString();
  });

  webhook("/twilio/callback", (_body, query) => {
    if (query.game && waiting.has(query.game)) return relayTwiml(domain, { game: query.game });
    const late = new twilio.twiml.VoiceResponse();
    late.hangup();
    return late.toString();
  });

  webhook("/twilio/ended", (body) => {
    const response = new twilio.twiml.VoiceResponse();
    if (body.SessionStatus === "failed") {
      log("ConversationRelay failed", { code: body.ErrorCode, message: body.ErrorMessage });
      response.say("Sorry, something went wrong on our side. This was only practice, and nothing has happened. Please call again.");
    }
    response.hangup();
    return response.toString();
  });

  app.get("/twilio/relay", { websocket: true }, (socket, req) => {
    // The docs don't say which scheme is signed for the handshake, so accept either, with or without a slash.
    const urls = ["wss", "https"].flatMap((s) => [`${s}://${domain}/twilio/relay`, `${s}://${domain}/twilio/relay/`]);
    if (!signed(req, urls, {})) return socket.close(1008, "signature");
    live++;
    let game: PhoneGame | null = null;

    const newGame = (from: string): PhoneGame => {
      const canCallBack = PHONE_NUMBER.test(from);
      const created: PhoneGame = new PhoneGame(options, canCallBack, () => {
        if (!mayCallBack(from)) return created.session.dispose();
        waiting.set(created.token, created);
        setTimeout(() => waiting.delete(created.token) && created.session.dispose(), KEEP_FOR_CALLBACK_MS).unref();
        options.placeCall(from, `https://${domain}/twilio/callback?game=${created.token}`).catch((err) => {
          log("Callback could not be placed", err instanceof Error ? err.message : err);
          waiting.delete(created.token);
          created.session.dispose();
        });
      });
      return created;
    };

    socket.on("message", (data) => {
      let raw: unknown;
      try {
        raw = JSON.parse(data.toString());
      } catch {
        return;
      }
      const parsed = RelayMessage.safeParse(raw);
      if (!parsed.success) return;
      const message = parsed.data;
      const run = (work: Promise<void>) => work.catch((err) => log("Call failed", err));

      if (message.type === "setup") {
        if (game) return;
        const token = message.customParameters?.game;
        if (token) {
          game = waiting.get(token) ?? null;
          if (!game) return socket.close();
          waiting.delete(token);
          game.attach(socket);
          return void run(game.session.handle({ type: "answer" }));
        }
        const from = message.from ?? "";
        game = newGame(from);
        game.attach(socket);
        const id = PHONE_NUMBER.test(from) ? callerId(from) : `anonymous-${randomUUID()}`;
        return void run(game.session.handle({ type: "start", callerId: id, scenario: "surprise" }));
      }
      if (!game) return;
      if (message.type === "prompt" && message.last !== false) void run(game.session.handle({ type: "prompt", text: message.voicePrompt }));
      if (message.type === "interrupt") void run(game.session.handle({ type: "interrupt", heard: message.utteranceUntilInterrupt ?? "" }));
      if (message.type === "dtmf") void run(game.session.handle({ type: "dtmf", digit: message.digit }));
      if (message.type === "error") log("ConversationRelay error", message.description);
    });

    socket.on("close", () => {
      live--;
      game?.detach();
      // The session stays alive to write the debrief and, if they asked for it, call back.
      game?.session.handle({ type: "hangup" }).catch((err) => log("Call failed", err));
    });
  });
}
