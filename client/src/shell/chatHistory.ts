import type { ChatSummary, SavedChat } from "../../../shared/chats.ts";

/** Saved AI chats in the workspace: see server/chats.ts. Images are never saved: tool steps keep only their text. */

async function json<T>(response: Response, fallback: string): Promise<T> {
  const body = await response.json().catch(() => ({})) as T & { error?: string };
  if (!response.ok) throw new Error(body.error ?? fallback);
  return body;
}

export async function listSavedChats() {
  return (await json<{ chats: ChatSummary[] }>(await fetch("/api/chats"), "The saved chats could not be listed.")).chats;
}

export async function loadChat(id: string) {
  return json<SavedChat>(await fetch(`/api/chats/${encodeURIComponent(id)}`), "That chat could not be opened.");
}

export async function saveChat(chat: SavedChat) {
  await json(await fetch(`/api/chats/${encodeURIComponent(chat.id)}`, {
    method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(chat),
  }), "This chat could not be saved.");
}

export async function removeSavedChat(id: string) {
  await json(await fetch(`/api/chats/${encodeURIComponent(id)}`, { method: "DELETE" }), "That chat could not be deleted.");
}

/** A chat's name in the list: its first question, shortened. */
export function chatTitle(messages: { role: string; content: string }[]) {
  const first = messages.find(({ role }) => role === "user")?.content.replace(/\s+/gu, " ").trim() ?? "";
  return first.length > 80 ? `${first.slice(0, 79)}…` : first || "New chat";
}
