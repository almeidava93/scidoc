import { z } from "zod";

/**
 * A saved AI chat, as the workspace keeps it: its messages as the chat panel holds them, with the tool steps the
 * model took, so a reopened chat sends the model the same conversation. Images are never saved.
 */
export const savedChat = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{6,64}$/u),
  title: z.string().max(200),
  created: z.string().max(40),
  updated: z.string().max(40),
  messages: z.array(z.looseObject({
    id: z.string().max(100),
    role: z.enum(["user", "assistant"]),
    content: z.string().max(450_000),
    sent: z.string().max(450_000),
  })).max(400),
});

export type SavedChat = z.infer<typeof savedChat>;
export type ChatSummary = { id: string; title: string; updated: string; messages: number };
