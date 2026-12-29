/**
 * Checks the Twilio settings in .env and points the number at this server.
 *
 *   npm run setup            check, and set the voice webhook
 *   npm run setup -- --buy   also buy a US number if the account has none (this costs money)
 */
import { pathToFileURL } from "node:url";
import twilio from "twilio";

type Client = Pick<ReturnType<typeof twilio>, "api" | "incomingPhoneNumbers" | "availablePhoneNumbers">;

export interface SetupOptions {
  sid: string;
  domain: string;
  number?: string;
  buy?: boolean;
  fetchMode?: (domain: string) => Promise<string>;
}

const askServer = async (domain: string): Promise<string> => {
  const res = await fetch(`https://${domain}/mode`, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`status ${res.status}`);
  return ((await res.json()) as { brain: string }).brain;
};

export async function setup(client: Client, o: SetupOptions): Promise<string[]> {
  const account = await client.api.v2010.accounts(o.sid).fetch();
  if (account.type === "Trial") throw new Error("This is a trial account, and ConversationRelay is blocked on trials. Upgrade it in the Twilio Console, then run this again.");

  const notes: string[] = [];
  const owned = await client.incomingPhoneNumbers.list(o.number ? { phoneNumber: o.number, limit: 1 } : { limit: 20 });
  let line = owned.find((n) => n.capabilities.voice);
  if (!line && o.number) throw new Error(`${o.number} isn't a voice number on this account. Check TWILIO_PHONE_NUMBER.`);
  if (!line) {
    if (!o.buy) throw new Error("This account has no voice number. Run `npm run setup -- --buy` to buy a US one, or buy one in the Console.");
    const [found] = await client.availablePhoneNumbers("US").local.list({ voiceEnabled: true, limit: 1 });
    if (!found) throw new Error("Twilio has no US voice numbers to offer right now.");
    line = await client.incomingPhoneNumbers.create({ phoneNumber: found.phoneNumber });
    notes.push(`Bought ${line.phoneNumber}.`);
  }

  await client.incomingPhoneNumbers(line.sid).update({ voiceUrl: `https://${o.domain}/twilio/voice`, voiceMethod: "POST" });
  notes.push(`${line.phoneNumber} now rings https://${o.domain}/twilio/voice.`);
  if (o.number !== line.phoneNumber) notes.push(`Put this in .env and on your host: TWILIO_PHONE_NUMBER=${line.phoneNumber}`);

  try {
    const brain = await (o.fetchMode ?? askServer)(o.domain);
    notes.push(brain === "claude" ? "The server is up and using Claude." : "The server is up, but it's using scripted replies. Set ANTHROPIC_API_KEY on the host.");
  } catch {
    notes.push(`The server didn't answer at https://${o.domain}. Start or deploy it before calling.`);
  }
  notes.push("Still to do in the Console: accept the AI/ML features addendum under Voice settings. This script can't check it.");
  return notes;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.loadEnvFile();
  } catch {
    // The settings may come from the environment instead.
  }
  const { TWILIO_ACCOUNT_SID: sid, TWILIO_AUTH_TOKEN: token, TWILIO_PHONE_NUMBER: number, PUBLIC_DOMAIN: domain } = process.env;
  try {
    if (!sid || !token || !domain) throw new Error("Set TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and PUBLIC_DOMAIN in .env first.");
    const notes = await setup(twilio(sid, token), { sid, domain, number: number || undefined, buy: process.argv.includes("--buy") });
    console.log(notes.join("\n"));
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  }
}
