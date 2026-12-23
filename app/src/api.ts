import { Channel, invoke } from "@tauri-apps/api/core";
import { refResolver, type DragRef, type RefLookup } from "@chris/ui";
import type { AgentCard } from "@chris/ui/agent";

/** Call a Rust command (src-tauri/src/lib.rs). */
export const call = <T = void>(cmd: string, args?: Record<string, unknown>) => invoke<T>(cmd, args);

/** One line from the agent service (~/system/nixos/pkgs/agent: docs/local-agent.md → The agent service). */
export type AgentEvent =
  | { event: "conversation"; id: string; title: string }
  | { event: "text"; delta: string }
  | { event: "card"; card: AgentCard; at?: number }
  | { event: "work"; work: Work }
  | { event: "handup"; to: string; why: string }
  | { event: "error"; message: string }
  | { event: "result"; [key: string]: unknown }
  | { event: "end" };

/** The record the agent keeps of one request: what it is done when, and which parts are still open. */
export type Work = { goal: string; done_when: { part: string; done: boolean }[]; left: string[] };

/** A message as the service keeps it. */
export type Shown = {
  role: "user" | "assistant";
  text: string;
  cards?: AgentCard[];
  /** Where each card falls in the text (card id → offset), so text and cards show in the order they came. */
  marks?: Record<string, number>;
  error?: string;
};
export type ConversationInfo = { id: string; title: string; updated: number; messages: number };

/** Send one request to the agent service; `onEvent` sees each event as it arrives. Resolves with all of them. */
export async function agent(req: Record<string, unknown>, onEvent?: (e: AgentEvent) => void): Promise<AgentEvent[]> {
  const events: AgentEvent[] = [];
  const channel = new Channel<AgentEvent>();
  // done when the service's own "end" arrives, not when invoke returns: a channel's messages can land after the call
  // that sent them has returned (large ones, like the conversation and model lists), and then "no answer from the
  // agent service" showed although the answer was on its way (2026-12-21)
  let ended!: () => void;
  const end = new Promise<void>((resolve) => (ended = resolve));
  channel.onmessage = (e) => {
    events.push(e);
    onEvent?.(e);
    if (e.event === "end") ended();
  };
  await invoke("agent", { req, onEvent: channel });
  await Promise.race([end, new Promise((r) => setTimeout(r, 10_000))]); // the Rust side returned: "end" was sent
  return events;
}

/** A one-shot request: its result, or a thrown error (the button that pressed it shows it failed). */
export async function agentResult<T = Record<string, unknown>>(req: Record<string, unknown>): Promise<T> {
  const events = await agent(req);
  const err = events.find((e) => e.event === "error");
  if (err && err.event === "error") throw new Error(err.message);
  const res = events.find((e) => e.event === "result");
  if (!res) throw new Error("no answer from the agent service");
  return res as unknown as T;
}

/** RefProvider's two hands: look a `kind:id` up and open it (the `ref` command, through the Rust side). */
const refText = (r: DragRef) => `${r.kind}:${r.id}`;
export const resolveRef = refResolver((r) => call<RefLookup | null>("ref_show", { r: refText(r) }));
export const openRef = (r: DragRef) => void call("ref_open", { r: refText(r) }).catch(() => {});
