import assert from "node:assert/strict";
import { beforeEach, mock, test } from "node:test";

Object.assign(process.env, {
  TELEGRAM_BOT_TOKEN: "100:token",
  TELEGRAM_BOT_USERNAME: "vova_bot",
  TELEGRAM_BOT_NAME: "Дядя Вова",
  OWNER_IDS: "1",
  PORT: "8080",
  OPENAI_API_KEY: "key",
  MONGODB_URI: "mongodb://localhost",
  TEMPERATURE: "0.7",
  DEFAULT_MINUS_MINUTES: "20",
  MESSAGES_LIMIT: "5",
  EVERY_NTH_MESSAGE: "15",
  MIN_MESSAGE_LENGTH: "20",
  MAX_TOKENS: "1000",
  MODEL: "gpt-6-luna",
});

// config is validated on import, so envs have to be set before it
const { Telegram } = require("telegraf") as typeof import("telegraf");
const { OpenAI } = require("openai") as typeof import("openai");
const service = require("@service").default;
const chatRepo = require("@repo/chat.repo").default;
const userRepo = require("@repo/user.repo").default;
const messageRepo = require("@repo/message.repo").default;
const requestRepo = require("@repo/request.repo").default;
const { getMentionQueue, getMentionText, MENTION_PHRASES } =
  require("@utils") as typeof import("../src/bot/utils");

const user = (userId: string, extra = {}) => ({
  userId,
  username: `user${userId}`,
  isBot: false,
  createdAt: new Date(),
  updatedAt: new Date(),
  ...extra,
});

let chat: any;
let users: any[];
let lastMessage: any;
let left: number[];
let sent: { chatId: number; text: string }[];
let llm: () => Promise<any>;
let saved: any[];
let requests: any[];
let llmParams: any;

beforeEach(() => {
  mock.restoreAll();
  mock.method(console, "error", () => {});
  mock.method(console, "log", () => {});
  chat = {
    chatId: "-5",
    chatMemberIds: ["100", "30", "4", "200"],
    botDescription: "дед",
  };
  users = [user("100", { isBot: true }), user("30"), user("4"), user("200")];
  lastMessage = { date: new Date() };
  left = [];
  sent = [];
  saved = [];
  requests = [];
  llm = async () => ({
    model: "m",
    choices: [{ message: { content: "анекдот" } }],
  });

  mock.method(chatRepo, "getWakedUp", async () => [chat]);
  mock.method(chatRepo, "getById", async () => chat);
  mock.method(chatRepo, "setLastMentionedUser", async (_: any, id: string) => {
    chat.lastMentionedUserId = id;
  });
  mock.method(userRepo, "getByIds", async () => users);
  mock.method(userRepo, "getById", async () => users[0]);
  mock.method(messageRepo, "getLastMessage", async () => lastMessage);
  mock.method(messageRepo, "getLastMessages", async () => []);
  mock.method(messageRepo, "removeOldMessages", async () => {});
  mock.method(messageRepo, "create", async (m: any) => saved.push(m));
  mock.method(requestRepo, "removeOldRequest", async () => {});
  mock.method(requestRepo, "create", async (r: any) => requests.push(r));
  mock.method(Telegram.prototype, "getChatMember", (async (
    _: any,
    id: number
  ) => ({ status: left.includes(id) ? "left" : "member" })) as any);
  mock.method(Telegram.prototype, "sendMessage", (async (
    chatId: number,
    text: string
  ) => {
    sent.push({ chatId, text });
    return {
      message_id: 1,
      date: 1,
      text,
      chat: { id: chatId },
      from: { id: 100, is_bot: true },
    };
  }) as any);
  mock.method(
    OpenAI.Chat.Completions.prototype,
    "create",
    ((params: any) => {
      llmParams = params;
      return llm();
    }) as any
  );
});

test("queue is ordered by id, continues after the last one and wraps", () => {
  const ids = (last?: string) =>
    getMentionQueue([user("30"), user("4"), user("200")], last).map(
      (u) => u.userId
    );
  assert.deepEqual(ids(), ["4", "30", "200"]);
  assert.deepEqual(ids("4"), ["30", "200", "4"]);
  assert.deepEqual(ids("200"), ["4", "30", "200"]);
  // the last mentioned participant is not in the chat anymore
  assert.deepEqual(ids("50"), ["200", "4", "30"]);
});

test("user without username is tagged by id with escaped name", () => {
  assert.equal(
    getMentionText(user("4", { username: undefined, firstName: "<Лёха>" }), "как сам"),
    '<a href="tg://user?id=4">&lt;Лёха&gt;</a>, как сам'
  );
});

test("every wake-up tags the next participant, never the bot", async () => {
  for (let i = 0; i < 4; i++) await service.wakeUpChat();

  assert.deepEqual(
    sent.map((m) => m.text.split(",")[0]),
    ["@user4", "@user30", "@user200", "@user4"]
  );
  for (const { text } of sent) {
    assert.ok(MENTION_PHRASES.some((p) => text.endsWith(`, ${p}`)));
  }
  assert.equal(saved.length, 0);
});

test("participants who left are skipped", async () => {
  left = [4];
  await service.wakeUpChat();
  assert.match(sent[0].text, /^@user30,/);
});

test("sleeping chat gets both the mention and the old wake-up", async () => {
  for (const last of [{ date: new Date("2020-01-01") }, null]) {
    sent = [];
    saved = [];
    lastMessage = last;
    await service.wakeUpChat();
    assert.equal(sent.length, 2);
    assert.equal(sent[1].text, "анекдот");
    assert.equal(saved.length, 1);
  }
  assert.equal(llmParams.max_completion_tokens, 1000);
  assert.equal(llmParams.reasoning_effort, "none");
  assert.equal("max_tokens" in llmParams, false);
});

test("mention is sent when OpenAI is out of credits, error is saved", async () => {
  lastMessage = null;
  llm = async () => {
    throw Object.assign(new Error("no credits"), {
      status: 429,
      code: "credit_balance_exhausted",
    });
  };
  await service.wakeUpChat();
  assert.equal(sent.length, 1);
  assert.equal(requests[0].error.code, "credit_balance_exhausted");
});
