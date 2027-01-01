import { IUser } from "@repo/index";

export const MENTION_PHRASES = [
  "ну че там",
  "че-то че-то",
  "рассказывай",
  "как сам",
  "че молчишь",
  "как жизня",
  "здорово заебал",
  "дружище, кружочек запиши",
  "ты там живой вообще?",
  "куда пропал",
  "че по планам",
  "давай, удиви деда",
  "скинь хоть фотку, че ты там",
  "когда уже увидимся-то",
  "ну и где тебя носит",
] as const;

/**
 * Participants in the order they should be mentioned: sorted by user id,
 * starting right after the one mentioned last time and wrapping around.
 */
export function getMentionQueue(
  users: IUser[],
  lastMentionedUserId?: string
): IUser[] {
  const sorted = [...users].sort((a, b) => compareIds(a.userId, b.userId));
  if (!lastMentionedUserId) {
    return sorted;
  }

  const next = sorted.findIndex(
    (u) => compareIds(u.userId, lastMentionedUserId) > 0
  );

  return next === -1
    ? sorted
    : [...sorted.slice(next), ...sorted.slice(0, next)];
}

/** Text for `parse_mode: "HTML"`; users without a username are tagged by id. */
export function getMentionText(user: IUser, phrase: string): string {
  const name = user.firstName || user.lastName || "дружище";
  const tag = user.username
    ? `@${user.username}`
    : `<a href="tg://user?id=${user.userId}">${escapeHtml(name)}</a>`;

  return `${tag}, ${escapeHtml(phrase)}`;
}

// Telegram ids are numeric strings of different length
function compareIds(a: string, b: string): number {
  return Number(a) - Number(b);
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}
