import { z } from "zod";

/**
 * The AI chat's conversation in a form every provider can be given: the author's messages, the model's turns
 * (text and the tools it called), and the results of those tools, which the editor runs on the live document.
 */

/** Steps the model may take before it must answer: reading, proposing edits and commenting. */
export const maxAgentSteps = 20;
/** Tool calls the model may make in one step. */
export const maxToolCalls = 20;
/** Base64 characters of one image a tool shows the model: about 3 MB. */
export const maxImageCharacters = 4_000_000;
/** Base64 characters of all images in one request, within the server's 8 MB limit for a chat step. */
export const maxConversationImageCharacters = 6_000_000;

const callId = z.string().min(1).max(200);
export const toolCall = z.object({
  id: callId,
  name: z.string().min(1).max(64),
  input: z.record(z.string(), z.unknown()),
  /** What must go back with the call: Gemini's thought signature, or OpenAI's encrypted reasoning. */
  signature: z.string().max(400_000).optional(),
});
/** An image a tool shows the model, such as a figure, as base64. The editor scales it down before sending. */
export const toolImage = z.object({
  mediaType: z.enum(["image/png", "image/jpeg", "image/webp", "image/gif"]),
  data: z.string().min(1).max(maxImageCharacters).regex(/^[A-Za-z0-9+/]+=*$/u),
});
export const toolResult = z.object({
  id: callId, name: z.string().min(1).max(64), content: z.string().max(200_000),
  images: z.array(toolImage).min(1).max(2).optional(),
});

export const agentMessage = z.discriminatedUnion("role", [
  z.object({ role: z.literal("user"), content: z.string().trim().min(1).max(450_000) }),
  z.object({ role: z.literal("assistant"), content: z.string().max(40_000), toolCalls: z.array(toolCall).max(maxToolCalls).optional() }),
  z.object({ role: z.literal("tool"), results: z.array(toolResult).min(1).max(maxToolCalls) }),
]);

export type ToolCall = z.infer<typeof toolCall>;
export type ToolResult = z.infer<typeof toolResult>;
export type ToolImage = z.infer<typeof toolImage>;
export type AgentMessage = z.infer<typeof agentMessage>;

/**
 * Whether a conversation is well formed: it starts with the author, every tool call is answered by the next
 * message and only then, an answer without tool calls is followed by the author, and it ends waiting for the
 * model: after the author or after tool results.
 */
export function wellFormed(messages: AgentMessage[]) {
  if (messages[0]?.role !== "user") return false;
  for (let index = 0; index < messages.length; index++) {
    const message = messages[index];
    const next = messages[index + 1];
    if (message.role === "user" && next && next.role !== "assistant") return false;
    if (message.role === "assistant") {
      const calls = message.toolCalls ?? [];
      if (!calls.length && !message.content.trim()) return false;
      if (!next) return false;
      if (calls.length) {
        if (next.role !== "tool") return false;
        const ids = new Set(calls.map(({ id }) => id));
        if (next.results.length !== ids.size || next.results.some(({ id }) => !ids.has(id))) return false;
      } else if (next.role !== "user") {
        return false;
      }
    }
    if (message.role === "tool" && (messages[index - 1]?.role !== "assistant" || (next && next.role !== "assistant"))) return false;
  }
  return true;
}

/** Base64 characters of the images in a conversation. */
export function imageCharacters(messages: AgentMessage[]) {
  let total = 0;
  for (const message of messages) {
    if (message.role !== "tool") continue;
    for (const result of message.results) for (const image of result.images ?? []) total += image.data.length;
  }
  return total;
}

/** The conversation without its images' data, to measure its text. */
export function withoutImages(messages: AgentMessage[]): AgentMessage[] {
  return messages.map((message) => message.role === "tool"
    ? { ...message, results: message.results.map(({ images: _images, ...result }) => result) } : message);
}
