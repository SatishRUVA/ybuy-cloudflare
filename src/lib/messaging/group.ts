import type { ChatMessage } from "./schema";

export type MessageGroup = { day: string; messages: ChatMessage[] };

/** Group consecutive messages by sender and local calendar day. */
export function groupMessages(messages: ChatMessage[]): MessageGroup[] {
  const groups: MessageGroup[] = [];
  for (const message of messages) {
    const day = new Date(message.createdAt).toDateString();
    const current = groups.at(-1);
    if (current && current.day === day && current.messages[0]?.mine === message.mine) {
      current.messages.push(message);
    } else {
      groups.push({ day, messages: [message] });
    }
  }
  return groups;
}
