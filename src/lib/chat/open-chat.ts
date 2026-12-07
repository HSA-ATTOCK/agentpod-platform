"use client";

import { routes } from "@/config/routes";

/** Asks an open Ask Baba page to show a chat (and scroll to one message). */
export const OPEN_CHAT_EVENT = "baba:open-chat";
export type OpenChatDetail = { conversationId: string; itemId?: string };

/** The address of a chat, scrolled to one message when itemId is given. */
export function chatHref(conversationId: string, itemId?: string) {
  return `${routes.ask}?c=${encodeURIComponent(conversationId)}${itemId ? `&m=${encodeURIComponent(itemId)}` : ""}`;
}

/**
 * Opens a chat at a message from anywhere (search results). While Ask Baba is showing it switches
 * straight away, even to the chat that's already open (the address alone wouldn't change); from other
 * pages it goes to Ask Baba.
 */
export function openChat(push: (href: string) => void, conversationId: string, itemId?: string) {
  // A showing Ask Baba page answers the event (and marks it handled); a hidden one doesn't listen
  const event = new CustomEvent<OpenChatDetail>(OPEN_CHAT_EVENT, { detail: { conversationId, itemId }, cancelable: true });
  const handled = !window.dispatchEvent(event);
  if (!handled) push(chatHref(conversationId, itemId));
}
