import { expect, test } from "vitest";
import { setup } from "../scripts/setup-twilio.ts";

function account(type: string, numbers: string[]) {
  const updates: unknown[] = [];
  const bought: string[] = [];
  const row = (phoneNumber: string) => ({ sid: "PN1", phoneNumber, capabilities: { voice: true } });
  const incomingPhoneNumbers = Object.assign(() => ({ update: async (u: unknown) => void updates.push(u) }), {
    list: async () => numbers.map(row),
    create: async ({ phoneNumber }: { phoneNumber: string }) => (bought.push(phoneNumber), row(phoneNumber)),
  });
  const client = {
    api: { v2010: { accounts: () => ({ fetch: async () => ({ type }) }) } },
    incomingPhoneNumbers,
    availablePhoneNumbers: () => ({ local: { list: async () => [{ phoneNumber: "+15555550100" }] } }),
  } as any;
  return { client, updates, bought };
}
const options = { sid: "AC1", domain: "calls.example.com", fetchMode: async () => "claude" };

test("points an existing number at the server", async () => {
  const a = account("Full", ["+15555550123"]);
  await setup(a.client, options);
  expect(a.updates).toEqual([{ voiceUrl: "https://calls.example.com/twilio/voice", voiceMethod: "POST" }]);
  expect(a.bought).toEqual([]);
});

test("trial accounts are refused", async () => {
  await expect(setup(account("Trial", []).client, options)).rejects.toThrow(/trial/);
});

test("never buys a number unless asked", async () => {
  const a = account("Full", []);
  await expect(setup(a.client, options)).rejects.toThrow(/--buy/);
  expect(a.bought).toEqual([]);
  await setup(a.client, { ...options, buy: true });
  expect(a.bought).toEqual(["+15555550100"]);
});
