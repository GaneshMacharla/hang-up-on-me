# Architecture

```mermaid
flowchart LR
  P[Caller's phone] <--> T[Twilio number]
  T -- "POST /twilio/voice (signed)" --> S[Fastify server]
  S -- "TwiML: ConversationRelay, three voices" --> T
  T <-- "WebSocket: prompt, interrupt, dtmf / text" --> A[Phone adapter]
  B[Browser phone] <-- WebSocket --> G
  A <--> G[GameSession]
  G -- "character and judge" --> H[Claude Haiku 5.5]
  G -- debrief --> O[Claude Opus 5.6]
  G -. "no key, or a failed request" .-> F[Scripted lines]
  G --> D[(Scores, levels, tricks)]
  G -- "hang up, with consent" --> C[Twilio Calls API]
  C -- callback --> P
```

## Three characters on one call

ConversationRelay is given three `<Language>` entries, each with its own ElevenLabs voice. The `lang` on each reply picks the voice, so the host, the scammer and the scammer's boss can share a call without a transfer.

## One turn

1. ConversationRelay transcribes the caller and sends a `prompt`.
2. Long numbers and email addresses are removed before any model sees the text.
3. Two requests start together. One streams the character's reply to Twilio as it is written. The other judges whether the caller is resisting, checking, wavering or giving in.
4. If the caller gave in, the host cuts the reply off and steps in.

## Interruptions

`utteranceUntilInterrupt` shortens the scammer's line to what the caller heard, so the character doesn't refer to words that were never spoken. Interrupting the welcome doesn't skip the notice that this is practice: the host gives a shorter version first.

## Hanging up

For most voice agents a closed socket is the end. Here it is the winning move. The session stays alive, writes the debrief and, if the caller agreed, rings back within five minutes. The callback carries a single-use token that reconnects it to the same game.

## When something fails

- A failed or slow model request is replaced by a scripted line, so the call doesn't go silent.
- If ConversationRelay fails, `/twilio/ended` tells the caller that it was only practice.
- Webhooks and the WebSocket handshake are refused without a valid Twilio signature.
