import OpenAITypes, { OpenAI, ClientOptions } from "openai";

import { ChatGPTResponseToSave } from "@repo/index";
import { config } from "@config";

export type ChatCompletionRequestMessage = Pick<
  OpenAITypes.Chat.Completions.ChatCompletionMessage,
  "role" | "content"
>;

const MODEL = config.model;

const TEMPERATURE = config.temperature;
const MAX_TOKENS = config.maxTokens;
const configuration: ClientOptions = {
  apiKey: config.openAIAPIKey,
};
const openai: OpenAI = new OpenAI(configuration);

export async function getCompletion(
  requestText: string
): Promise<ChatGPTResponseToSave | undefined> {
  return requestLLM([{ role: "user" as any, content: requestText }]);
}

export async function getChat(
  requestChat: ChatCompletionRequestMessage[]
): Promise<ChatGPTResponseToSave | undefined> {
  return requestLLM(requestChat);
}

async function requestLLM(
  requestChat: ChatCompletionRequestMessage[]
): Promise<ChatGPTResponseToSave> {
  // Errors are not caught here: the caller logs them and saves to the db
  const response = await openai.chat.completions.create({
    model: MODEL,
    messages: requestChat.map((e) => ({
      role: e.role,
      content: e.content,
    })),
    max_completion_tokens: MAX_TOKENS,
    ...getSamplingParams(),
  });

  return {
    text: response.choices[0].message.content ?? undefined,
    model: response.model,
    usage: response.usage,
  };
}

// gpt-4* models don't know about `reasoning_effort`, while newer ones accept
// `temperature` only when reasoning is turned off
function getSamplingParams(): Pick<
  OpenAITypes.Chat.Completions.ChatCompletionCreateParamsNonStreaming,
  "temperature" | "reasoning_effort"
> {
  if (MODEL.startsWith("gpt-4")) {
    return { temperature: TEMPERATURE };
  }

  const effort = (config.reasoningEffort ||
    "none") as OpenAITypes.ReasoningEffort;

  return effort === "none"
    ? { reasoning_effort: effort, temperature: TEMPERATURE }
    : { reasoning_effort: effort };
}
