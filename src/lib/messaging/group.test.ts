import { groupMessages } from "./group";
import type { ChatMessage } from "./schema";

const message = (id: number, mine: boolean, createdAt: string): ChatMessage => ({
  id, mine, createdAt, body: "Hello", role: mine ? "renter" : "owner",
  redacted: false, senderName: null, readAt: null, photoPath: null,
});

it("groups only consecutive messages from the same sender on the same day", () => {
  const at = (day: number, hour: number) => new Date(2026, 11, day, hour).toISOString();
  const messages = [
    message(1, true, at(1, 10)),
    message(2, true, at(1, 11)),
    message(3, false, at(1, 12)),
    message(4, true, at(1, 13)),
    message(5, true, at(3, 13)),
  ];
  expect(groupMessages(messages).map((group) => group.messages.map((item) => item.id)))
    .toEqual([[1, 2], [3], [4], [5]]);
  expect(groupMessages([])).toEqual([]);
});
