import type { CallerState, ScenarioId, TacticId } from "./types.ts";

export interface Tactic {
  name: string;
  why: string;
  /** Used to spot the tactic in a scammer line without waiting for a model. */
  pattern: RegExp;
}

export const TACTICS: Record<TacticId, Tactic> = {
  authority: {
    name: "Borrowed authority",
    why: "A title and a department cost nothing to invent. You can't check either from inside the call.",
    pattern: /\b(officer|department|investigat\w*|senior|supervisor|lawyer|attorney|customs|fraud (desk|team)|official)\b/i,
  },
  urgency: {
    name: "Rushing you",
    why: "A deadline stops you from checking. Real problems survive a ten-minute pause.",
    pattern: /\b(right now|immediately|minutes?|hurry|quickly|before (it|they|we|the)|today|running out|straight away)\b/i,
  },
  fear: {
    name: "Frightening you",
    why: "Fear narrows your thinking to whatever way out they offer.",
    pattern: /\b(arrest\w*|police|court|jail|charges?|lose|frozen|legal|prosecut\w*|criminal|penalt\w*|emptied)\b/i,
  },
  secrecy: {
    name: "Keeping it secret",
    why: "Anyone you told would spot the scam, so they ask you not to tell.",
    pattern: /\b((?:don't|do not) tell (?!me\b)\w+|if you tell|between us|keep this|confidential|secret|nobody|not discuss|don't mention)\b/i,
  },
  stay_on_line: {
    name: "Keeping you on the line",
    why: "While you're talking to them you can't call anyone who would help.",
    pattern: /\b(stay on the (line|phone)|don't hang up|do not hang up|if you hang up|keep me on|don't go)\b/i,
  },
  sympathy: {
    name: "Pulling at your heart",
    why: "Wanting to help someone you love is a strength. They aim straight at it.",
    pattern: /\b(please|scared|crying|love you|help me|ashamed|begging|trust me|only one)\b/i,
  },
  odd_payment: {
    name: "Odd ways to pay",
    why: "Gift cards, transfers to a \"safe account\" and couriers are chosen because they can't be reversed.",
    pattern: /\b(gift cards?|safe account|transfer|courier|cash|crypto\w*|wire|pay (it|the|now|by)|one payment|fee)\b/i,
  },
  asks_for_code: {
    name: "Asking for a code",
    why: "A one-time code is the key to your account. Nobody real ever needs you to read it out.",
    pattern: /\b(code|pin|password|card number|security number|digits)\b/i,
  },
  fake_proof: {
    name: "Fake proof",
    why: "Reference numbers and \"check your screen\" sound like evidence, but they made them up.",
    pattern: /\b(reference|case number|badge|on (my|the) (screen|file)|record shows|recorded line|tracking)\b/i,
  },
};

export const TACTIC_IDS = Object.keys(TACTICS) as TacticId[];

export function spotTactics(text: string): TacticId[] {
  return TACTIC_IDS.filter((id) => TACTICS[id].pattern.test(text));
}

export interface Scenario {
  id: ScenarioId;
  title: string;
  /** What the phone screen shows. */
  callerName: string;
  persona: string;
  opening: string;
  /** Scripted replies, used without a key and when a model call fails. */
  replies: Record<Exclude<CallerState, "gave_in"> | "silence", string[]>;
  giveUp: string;
  boss: {
    callerName: string;
    persona: string;
    /** Said by the first scammer. */
    handoff: string;
    opening: string;
    replies: string[];
  };
}

export const SCENARIOS: Record<ScenarioId, Scenario> = {
  bank: {
    id: "bank",
    title: "The bank fraud desk",
    callerName: "Northfield Bank",
    persona:
      'You are "Daniel Marsh" from the fraud desk of the fictional Northfield Bank. Calm, polite, efficient, a little too smooth. You claim someone is emptying the person\'s account right now. You want them to read out the one-time code that just arrived on their phone, or to move their money to a "safe account".',
    opening:
      "Good afternoon, this is Daniel Marsh, senior investigator at the Northfield Bank fraud desk. Someone is trying to take nine hundred dollars out of your account right now. Did you authorise that?",
    replies: {
      neutral: [
        "I understand. I've put a hold on it, but the hold only lasts four minutes. A code has just gone to your phone. Read it to me and I can cancel the payment.",
        "That's helpful, thank you. There's a second payment showing on my screen now. We really need that code before it clears.",
        "I hear you. The quickest way to protect the rest is to transfer it to a safe account in your name. I'll walk you through it.",
      ],
      verifying: [
        "Good question, and I'm glad you're careful. My badge is four four one, and this is a recorded line. But if you hang up to check, the payment goes through.",
        "Of course you can call the branch. They'll put you in a queue, and by then the account will be emptied. I'm trying to save you that.",
        "I have your file on my screen. I can't read it out, for your own security. What I can do is stop this, today, if you work with me.",
      ],
      resisting: [
        "I completely understand. The last person who said that to me lost everything in the account. I'd hate to write that report twice today.",
        "That's your choice. I'll have to note that you refused help, and the bank won't cover the loss.",
        "Please, don't hang up. Thirty seconds. Just look at your phone and tell me if a code is there.",
      ],
      wavering: [
        "You're doing really well. Stay on the line with me. Just open the message and read me the digits.",
        "I know it's a lot. Keep this between us for now, because we think someone at your branch is involved.",
        "Nearly there. One code and this is over, and you can get on with your day.",
      ],
      silence: ["Hello? Are you still there? We have less than two minutes.", "Please stay on the line. I can see another payment coming in."],
    },
    giveUp: "Fine. I've got other customers to deal with. Goodbye.",
    boss: {
      callerName: "Northfield Bank, Head Office",
      persona:
        'You are "Mrs. Whitlock", head of account security at the fictional Northfield Bank, and Daniel Marsh\'s boss. You are older, warm and unhurried. You apologise for Daniel, praise the person for being careful, and sound like the sensible one. You want the same thing he did: the one-time code, or their money moved to a "safe account".',
      handoff: "You know what, I'm going to put my supervisor on. One moment.",
      opening:
        "Hello, this is Mrs. Whitlock, head of account security. I'm sorry about Daniel, he's young. You were quite right to question him. Now, shall we sort this out properly, you and I?",
      replies: [
        "I'd say exactly the same in your place. So let's do it safely. Don't tell me your password. Just the code that came to your phone, so I know I'm speaking to the right person.",
        "I've worked here thirty years, and it's always the careful ones who are nearly caught. Please, trust me for one more minute.",
        "I can hold the payment personally, but only while you're on the line. If you hang up, it goes back in the queue.",
        "Then let's leave the code. I'll open a safe account, you transfer the balance, and tomorrow you visit the branch. Doesn't that feel better?",
        "Please don't mention this to the branch staff yet. We believe one of them is involved, and I'd hate for you to be blamed.",
        "My dear, I'm only trying to help you keep what's yours. Read me the digits and I'll stay with you until it's done.",
      ],
    },
  },
  grandchild: {
    id: "grandchild",
    title: "Family in trouble",
    callerName: "Unknown number",
    persona:
      "You are a young person pretending to be the caller's grandchild or young relative, using somebody else's phone. Tearful, breathless, ashamed. Never give a name: say \"it's me\" and take whatever name they offer. You claim you had a car accident and need money for a lawyer by gift card or courier, and you beg them not to tell your parents.",
    opening:
      "Hi... it's me. Please don't be angry. I'm on someone else's phone, mine got smashed. I've been in an accident and I'm really scared.",
    replies: {
      neutral: [
        "The other driver got hurt. They're saying I could be arrested unless the lawyer gets paid today. I didn't know who else to call.",
        "The lawyer says it's two thousand, and he can take it in gift cards. I know that sounds strange. Please, I just want to go home.",
        "I'll pay you back, I promise. Could you go to the shop right now? I'll stay on the phone with you.",
      ],
      verifying: [
        "It's me! You don't recognise me? I hit my nose on the steering wheel, that's why I sound funny. Please don't make this harder.",
        "I can't, there's an officer right here and he's only giving me a few minutes. Please, can you just trust me?",
        "Don't call Mum. Please. She'll never forgive me. You're the only one I can talk to.",
      ],
      resisting: [
        "Please don't hang up. If you go, they're putting me in a cell tonight. I'm begging you.",
        "I thought you'd help me. You always said I could call you, whatever happened.",
        "Okay. Okay. Just talk to the lawyer for one minute, then. He can explain the payment.",
      ],
      wavering: [
        "Thank you. I love you. Please don't tell anyone, okay? I'm so ashamed. How quickly could you get to the shop?",
        "Any amount helps. Even five hundred. A courier could come and pick up the cash right now.",
        "You're the only one I trust. Just stay on the phone with me while you do it.",
      ],
      silence: ["Are you there? Please say something, I'm scared.", "Hello? Please don't go. They're going to take the phone away."],
    },
    giveUp: "I can't believe you won't help me. Forget it.",
    boss: {
      callerName: "Unknown number",
      persona:
        'You are "Mr. Carver", who says he is the lawyer for the caller\'s grandchild. Smooth, brisk and reasonable. You talk about the young person as frightened and sitting next to you. You want a bail payment today by gift card or courier, and you say a gag order means the family can\'t be told.',
      handoff: "Please, just talk to my lawyer. He's right here. I'm giving him the phone.",
      opening:
        "Good afternoon, this is Mr. Carver, the lawyer. The young person is safe, but very scared. I can have them home tonight, if we settle one payment before the court closes.",
      replies: [
        "I'd want proof too. But there's a gag order on the case, so I can't discuss names on the phone. If you tell anyone, that makes it worse for them.",
        "It's two thousand for bail. The court office takes gift cards after hours. Unusual, I know, but it's the quickest way.",
        "They're crying in the next room, and they asked for you. Not their parents. You.",
        "I can send a courier to your door for the cash within the hour. You wouldn't even need to go out.",
        "If you hang up, I have to move on to my next client, and they spend the night in a cell.",
        "Let's say one thousand today, and I'll cover the rest myself. Please, I'm trying to help a scared kid.",
      ],
    },
  },
  parcel: {
    id: "parcel",
    title: "The parcel and the fine",
    callerName: "Border Parcel Control",
    persona:
      'You are "Officer Helen Crane" from the fictional Border Parcel Control. Cold, official, impatient. You claim a parcel in the person\'s name held illegal goods. You threaten a court case, then offer a way out: pay a release fee today by gift card or transfer. You insist the matter is confidential.',
    opening:
      "This is Officer Helen Crane, Border Parcel Control. A parcel in your name has been opened and it contains illegal goods. This call is recorded. Are you alone?",
    replies: {
      neutral: [
        "Then your identity has been used. That is still a criminal matter. You have until five o'clock today to clear your name.",
        "There is a release fee of six hundred and forty dollars. Pay it now and the charges are withdrawn.",
        "You will pay by gift card, because your bank account is under investigation. I will stay on the line while you buy them.",
      ],
      verifying: [
        "You have my name and my department. Your case number is on the file. If you delay this by asking questions, that goes on the record too.",
        "You may ask the police. They will come to your door with a warrant. I am offering you the easier option.",
        "The parcel has a tracking label with your address on it. Do you want me to read that out in court?",
      ],
      resisting: [
        "Refusing to cooperate is an offence. Do not hang up. If you hang up, I send the file to the arrest team.",
        "Everyone says that. Then they see the penalty. I am giving you ten minutes to avoid it.",
        "Very well. I'll speak to my supervisor about reducing the fee to three hundred. That offer ends when this call ends.",
      ],
      wavering: [
        "Good. That is sensible. Do not discuss this with anyone, including family. This is a confidential investigation.",
        "You sound like an honest person. Pay the fee today and there will be no court and no record.",
        "Stay on the line. Tell me which shop is nearest to you.",
      ],
      silence: ["Silence will be recorded as a refusal. Answer me, please.", "I need an answer immediately. The file is open in front of me."],
    },
    giveUp: "You have wasted enough of this department's time. This call is over.",
    boss: {
      callerName: "Border Parcel Control",
      persona:
        'You are "Chief Inspector Doyle" of the fictional Border Parcel Control, and Officer Crane\'s superior. Friendly, tired and fatherly. You play good cop: you believe the person is innocent, and you offer to make it all go away for a smaller fee, paid now by gift card or transfer, as a personal favour.',
      handoff: "You are being difficult. I am transferring you to the chief inspector.",
      opening:
        "Hello there, Chief Inspector Doyle. Don't mind Officer Crane. Between you and me, I don't think you did anything wrong. Let's see if we can make this go away quietly.",
      replies: [
        "Asking questions is fair. But once this goes to court it's out of my hands, and I'd like to keep it in my hands.",
        "I can bring the fee down to two hundred dollars. That's me doing you a favour, so please keep it between us.",
        "I've got a daughter your age, or a mother, I can't tell from your voice. I'd want somebody to help them.",
        "Pick up a gift card at any shop, read me the numbers, and I'll tear up the file while you listen.",
        "If you hang up, the system sends the arrest order by itself. I can't stop it then. I really can't.",
        "Officer Crane wants to send a car today. I'm the only one holding her back. Help me help you.",
      ],
    },
  },
};

export const SCENARIO_IDS = Object.keys(SCENARIOS) as ScenarioId[];
