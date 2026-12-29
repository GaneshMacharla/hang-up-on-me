# Hang Up On Me

A phone game for practising scam calls. An AI character calls and tries to talk you out of your money. You win by hanging up. Then the host calls you back and explains which tricks were used on you.

It is for older people and their families, who are often told to "just hang up" but rarely get to practise it.

Play it on a phone line, through Twilio ConversationRelay, or in the browser. Both run the same game.

## Run it

Needs Node 24 or later, and Chrome or Edge for speech.

```
npm ci
npm start
```

Open http://localhost:3000. Without an API key the scammer uses scripted replies. For live AI replies, copy `.env.example` to `.env`, set `ANTHROPIC_API_KEY`, and restart.

## Connect the phone line

1. You need an upgraded Twilio account with a voice number. ConversationRelay isn't available on trial accounts. Accept the AI features addendum in the Console's voice settings.
2. Fill in the Twilio settings in `.env`. `PUBLIC_DOMAIN` is a host name that reaches this server over HTTPS, such as a tunnel or your hosting service.
3. Run `npm run setup`. It checks the account and points the number at `https://PUBLIC_DOMAIN/twilio/voice`. Add `-- --buy` to buy a US number, which costs money.
4. For callbacks abroad, allow the country under Voice geographic permissions.

## Deploy

The `Dockerfile` runs on any host that supports WebSockets. Pass the settings from `.env.example` as environment variables, and use a plan that doesn't sleep, because Twilio won't wait for a cold start. Mount a volume at `/app/data` to keep scores between deploys.

## How a phone call flows

```
caller -> Twilio number -> POST /twilio/voice  -> TwiML with three voices
       -> ConversationRelay (speech to text, text to speech, turn detection)
       <-> /twilio/relay WebSocket  <-> GameSession <-> Claude
hang up -> debrief is written -> Twilio calls back -> host speaks
```

## How a call works

1. The host explains that it's practice and asks if you want a callback.
2. The scammer calls. You can talk over them, stay silent, ask questions or press `#` to stop.
3. Push back twice and the scammer hands you to the boss, who has another voice and another approach.
4. The call ends when you hang up (a win), agree or read out a code (caught), or outlast them.
5. The host gives you a score, quotes the lines that mattered, and suggests what to say next time. A score of 70 or more unlocks a harder scammer, who goes for the trick that has worked on you before.

## Code

| File | Job |
|---|---|
| `src/session.ts` | One call: phases, interruptions, silence, callback. Knows nothing about browsers or Twilio |
| `src/claude.ts` | The character, the judge and the debrief, using Claude |
| `src/brain.ts` | The same three jobs from a script, used without a key or when a request fails |
| `src/rules.ts` | Number redaction and scoring |
| `src/scenarios.ts` | The three scams and the nine tricks |
| `src/server.ts` | Web server and the call WebSocket |
| `src/twilio.ts` | The phone line: TwiML, ConversationRelay messages, signature checks, callbacks |
| `web/` | The browser phone |

`npm test` runs the tests. They use no API key.

How the parts fit together: [ARCHITECTURE.md](ARCHITECTURE.md).

## Safety

- The organisations are fictional, and the host says it's an AI and a simulation before every call.
- Long numbers and email addresses are removed on the server before text reaches a model. Only scores, levels and which tricks worked are saved, never transcripts. Phone numbers are saved as a keyed hash.
- In Chrome, speech recognition sends microphone audio to Google.
- The callback only happens if you agree to it, and only to the number that called.

## Licence

MIT
