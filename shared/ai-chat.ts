import { z } from "zod";

/**
 * The AI chat's conversation in a form every provider can be given: the author's messages, the model's turns
 * (text and the tools it called), and the results of those tools, which the editor runs on the live document.
 */

/** Steps the model may take before it must answer: reading, proposing edits and commenting. */
export const maxAgentSteps = 8;
/** Tool calls the model may make in one step. */
export const maxToolCalls = 20;

const callId = z.string().min(1).max(200);
export const toolCall = z.object({
  id: callId,
  name: z.string().min(1).max(64),
  input: z.record(z.string(), z.unknown()),
  /** What must go back with the call: Gemini's thought signature, or OpenAI's encrypted reasoning. */
  signature: z.string().max(400_000).optional(),
});
export const toolResult = z.object({ id: callId, name: z.string().min(1).max(64), content: z.string().max(200_000) });

export const agentMessage = z.discriminatedUnion("role", [
  z.object({ role: z.literal("user"), content: z.string().trim().min(1).max(450_000) }),
  z.object({ role: z.literal("assistant"), content: z.string().max(40_000), toolCalls: z.array(toolCall).max(maxToolCalls).optional() }),
  z.object({ role: z.literal("tool"), results: z.array(toolResult).min(1).max(maxToolCalls) }),
]);

export type ToolCall = z.infer<typeof toolCall>;
export type ToolResult = z.infer<typeof toolResult>;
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
