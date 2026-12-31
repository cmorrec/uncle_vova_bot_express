import { DateTime } from "luxon";
import { config } from "@config";
import chatRepo from "@repo/chat.repo";
import messageRepo from "@repo/message.repo";
import userRepo from "@repo/user.repo";
import {
  availableTextTypes,
  DEFAULT_MINUS_MINUTES,
  EVERY_NTH_MESSAGE,
  MESSAGES_LIMIT,
  MIN_MESSAGE_LENGTH,
  takeRight,
  uniqBy,
  getDateTime,
  getMentionQueue,
  getMentionText,
  handleError,
  MENTION_PHRASES,
} from "@utils";
import { UpdateDBInfo } from "@types";
import getChatGPT from "@chat-gpt";
import { Telegraf, Telegram } from "telegraf";
import { saveReplyMessage } from "@middlewares";
import { IChat, IMessage, IUser } from "@repo/index";
import requestRepo from "@repo/request.repo";
import { extractText } from "src/bot/utils/extract-text";
import { randomInteger } from "src/bot/utils/random-integer";

type ResultType = { answer: string; isFormal: boolean };

class AppService {
  private username = config.botUsername;
  private FORMAL_MENTIONS = ["Темин бот", "бот Темы"];
  private INFORMAL_MENTIONS = [
    `@${this.username}`,
    config.botName,
    "Дядя Вов",
    "Дядь Вов",
    "Тятя Вов",
    "Тять Вов",
    "ДядяВов",
    "ДядьВов",
    "ТятяВов",
    "ТятьВов",
  ];

  // @Cron('0 0 17 * * *')
  // since we use lambda + api gateway
  async wakeUpChat() {
    console.log("[AppService][wakeUpChat]", new Date());
    await this.cleanRedundantInfo().catch((e) =>
      handleError(e, "cleanRedundantInfo")
    );
    const chats = await chatRepo.getWakedUp();
    const { telegram } = new Telegraf(config.botToken);

    // Goes first since it doesn't depend on OpenAI and must always be sent
    for (const chat of chats) {
      try {
        await this.mentionNextMember(telegram, chat);
      } catch (e) {
        handleError(e, `mention in chat ${chat.chatId}`);
      }
    }

    for (const chat of await this.getSleepingChats(chats)) {
      try {
        await this.wakeUpSleepingChat(telegram, chat);
      } catch (e) {
        handleError(e, `wake up chat ${chat.chatId}`);
      }
    }
  }

  private async mentionNextMember(telegram: Telegram, chat: IChat) {
    const botId = config.botToken.split(":")[0];
    const users = (await userRepo.getByIds(chat.chatMemberIds ?? [])).filter(
      (u) => !u.isBot && u.userId !== botId
    );

    for (const user of getMentionQueue(users, chat.lastMentionedUserId)) {
      if (await this.hasLeftChat(telegram, chat, user)) {
        continue;
      }

      const phrase =
        MENTION_PHRASES[randomInteger(0, MENTION_PHRASES.length - 1)];
      // Isn't saved to the db on purpose: otherwise the chat would never be
      // considered as sleeping and the "every nth message" counter would reset
      await telegram.sendMessage(
        Number(chat.chatId),
        getMentionText(user, phrase),
        { parse_mode: "HTML" }
      );
      await chatRepo.setLastMentionedUser(chat.chatId, user.userId);

      return;
    }

    console.warn(`Nobody to mention in chat ${chat.chatId}`);
  }

  private async hasLeftChat(
    telegram: Telegram,
    chat: IChat,
    user: IUser
  ): Promise<boolean> {
    try {
      const { status } = await telegram.getChatMember(
        Number(chat.chatId),
        Number(user.userId)
      );

      return status === "left" || status === "kicked";
    } catch (e) {
      // can't check, so it's better to mention than to stay silent
      handleError(e, `getChatMember in chat ${chat.chatId}`);

      return false;
    }
  }

  private async getSleepingChats(chats: IChat[]): Promise<IChat[]> {
    const initDate = DateTime.local().minus({ days: 3 }).toJSDate();
    const lastMessages = await Promise.all(
      chats.map((c) => messageRepo.getLastMessage(c.chatId))
    );

    // Old messages are removed from the db, so no messages means that
    // the chat has been silent for even longer
    return chats.filter((_, i) => {
      const lastMessage = lastMessages[i];

      return !lastMessage || lastMessage.date < initDate;
    });
  }

  private async wakeUpSleepingChat(telegram: Telegram, chat: IChat) {
    const answer = await getChatGPT({
      messages: [],
      character: chat,
      mode: "wakeup",
    });

    if (answer) {
      const newMessage = await telegram.sendMessage(
        Number(chat.chatId),
        answer
      );
      await saveReplyMessage({
        needSave: true,
        newMessage: newMessage as any,
        isFormal: false,
      });
    }
  }

  async getAnswer(updateDBInfo: UpdateDBInfo): Promise<ResultType | undefined> {
    const text = extractText(updateDBInfo);
    if (!text) {
      return undefined;
    }

    let result: ResultType | undefined = undefined;

    if (this.isRepliedBotMessage(updateDBInfo)) {
      result = await this.getAnswerOnReply(updateDBInfo);
    } else if (this.hasMention(text)) {
      result = await this.getAnswerOnMention(updateDBInfo);
    } else {
      result = await this.getDefaultAnswer(updateDBInfo);
    }

    return result;
  }

  private async getAnswerOnReply({
    chat,
    message,
    repliedMessage,
  }: Required<UpdateDBInfo>): Promise<ResultType | undefined> {
    const firstMessage =
      (await messageRepo.getByChatAndId({
        messageId: message.messageThreadId,
        chatId: chat.chatId,
      })) ??
      repliedMessage ??
      message;
    if (!firstMessage) {
      return undefined;
    }

    const messages = await this.getMessagesForChatGPTRequest({
      chatId: chat.chatId,
      date: firstMessage.date,
      // TODO can't reply on old messages, fix it
      limit: MESSAGES_LIMIT * 2,
    });
    const isInformal = this.isInformalChatGPTRequest(messages, chat);
    const answer = await getChatGPT({
      messages: messages,
      mode: "answer",
      character: isInformal ? chat : undefined,
    });

    return answer ? { answer, isFormal: !isInformal } : undefined;
  }

  private async getAnswerOnMention({
    chat,
    message,
  }: UpdateDBInfo): Promise<ResultType | undefined> {
    const messages = await this.getMessagesForChatGPTRequest({
      chatId: chat.chatId,
      date: message.date,
    });
    const isInformal =
      this.hasInformalMention((message.text ?? message.caption)!) ||
      (this.isInformalChatGPTRequest(messages, chat) &&
        !this.hasFormalMention((message.text ?? message.caption)!));
    const answer = await getChatGPT({
      messages: messages,
      mode: "answer",
      character: isInformal ? chat : undefined,
    });

    return answer ? { answer, isFormal: !isInformal } : undefined;
  }

  private async getDefaultAnswer({
    chat,
  }: UpdateDBInfo): Promise<ResultType | undefined> {
    const lastMessage =
      (await messageRepo.getLastBotMessage(chat.chatId)) ??
      (await messageRepo.getLastMessage(chat.chatId))!;

    const messages = await this.getMessagesForChatGPTRequest({
      chatId: chat.chatId,
      date: lastMessage.date,
      minusMinutes: 0,
      // if less than a half big messages, maybe don't need to interrupt
      limit: EVERY_NTH_MESSAGE * 2,
    });

    if (
      messages.filter(
        (e) =>
          (e.text?.length ?? 0) > MIN_MESSAGE_LENGTH ||
          (e.caption?.length ?? 0) > MIN_MESSAGE_LENGTH
      ).length < EVERY_NTH_MESSAGE
    ) {
      return undefined;
    }

    const answer = await getChatGPT({
      messages: takeRight(messages, MESSAGES_LIMIT),
      mode: "interrupt",
      character: chat,
    });

    return answer ? { answer, isFormal: false } : undefined;
  }

  private hasMention(text: string): boolean {
    return this.getAllMentions().some((e) =>
      text.toLowerCase().includes(e.toLowerCase())
    );
  }

  private hasInformalMention(text: string): boolean {
    return this.getInformalMentions().some((e) =>
      text.toLowerCase().includes(e.toLowerCase())
    );
  }

  private hasFormalMention(text: string): boolean {
    return this.getFormalMentions().some((e) =>
      text.toLowerCase().includes(e.toLowerCase())
    );
  }

  private isRepliedBotMessage(
    updateDBInfo: UpdateDBInfo
  ): updateDBInfo is Required<UpdateDBInfo> {
    return (
      updateDBInfo.repliedMessage !== null &&
      updateDBInfo.repliedMessage.from.username === this.username
    );
  }

  private async getMessagesForChatGPTRequest({
    chatId,
    date,
    minusMinutes = DEFAULT_MINUS_MINUTES,
    limit = MESSAGES_LIMIT,
  }: {
    chatId: string;
    date: Date;
    minusMinutes?: number;
    limit?: number;
  }): Promise<(IMessage & { user: IUser })[]> {
    const initDate = getDateTime(date)!
      .minus({ minutes: minusMinutes })
      .toJSDate();

    const messages = await messageRepo.getLastMessages({
      chatId: chatId,
      date: initDate,
      limit: limit,
      types: availableTextTypes,
    });

    // TODO change for join
    const userIds = uniqBy(messages, (e) => e.userId).map((e) => e.userId);
    // chain()
    //   .map((e) => e.userId)
    //   .uniq()
    //   .value();
    const users = await userRepo.getByIds(userIds);

    return messages.map((m) => ({
      ...m,
      user: users.find((u) => u.userId === m.userId)!,
    }));
  }

  private isInformalChatGPTRequest(messages: IMessage[], chat: IChat): boolean {
    // nothing -> character, formal -> undefined, informal -> character
    return (
      Boolean(chat.botDescription || chat.botQuotes?.length) &&
      (messages.some(
        (e) => e.isMainBotMessage && e.isFormalMessage === false
      ) ||
        messages.every((e) => !e.isMainBotMessage))
    );
  }

  private getAllMentions() {
    return this.getFormalMentions().concat(this.getInformalMentions());
  }

  public getFormalMentions() {
    return this.FORMAL_MENTIONS;
  }

  public getInformalMentions() {
    return this.INFORMAL_MENTIONS;
  }

  public async cleanRedundantInfo() {
    const now = DateTime.now();
    await Promise.all([
      messageRepo.removeOldMessages(now.minus({ weeks: 2 })),
      requestRepo.removeOldRequest(now.minus({ weeks: 5 })),
    ]);
  }
}

export default new AppService();
