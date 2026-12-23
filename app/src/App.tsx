import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { PROVIDER_LOGOS } from "./logos";
import { AppShell, Icon, RefProvider, NavItem, ResizableSidebar, Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SidebarHeader, SidebarSection, ToastProvider, TooltipProvider, useToast } from "@chris/ui";
import { RingGauge } from "@chris/ui/charts";
import { AgentCards, parseCard, type AgentCard, type AgentCardAction } from "@chris/ui/agent";
import { ChatComposer, ChatError, ChatLog, ChatMessage, ChatSuggestions, ChatThinking } from "@chris/ui/chat";
import { Markdown } from "@chris/ui/markdown";

import { agent, agentResult, call, openRef, resolveRef, type ConversationInfo, type Shown, type Work } from "./api";
import { chatHelp } from "./help";

const SUGGESTIONS = ["What drives do I have, and how full are they?", "Did any services fail today?", "What theme am I using?"];
const NEW = "";

/** A model the agent can use (the service's `backends`): one of Ollama's that call tools, or a free cloud one. */
/** What's left of a cloud model's allowance (the service's `left`). Without per_day (Google sends no limits until one
 *  is hit) only `used`, the requests counted today, is known. */
type Left = { requests: number | null; per_day: number | null; used?: number; tokens: number | null; per_minute: number | null; full_at: number };
type Backend = { name: string; provider: string; group: string; model: string; private: boolean; ready: boolean; why?: string; left?: Left };

const k = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : `${n}`);

/** What's left of a cloud model's allowance now (the provider's own count, from its last answer): the tighter of the
 *  day's requests and the minute's tokens, as a share, and both in words. */
function leftOf(left: Left) {
  const day = left.per_day && left.requests != null ? left.requests / left.per_day : 1;
  const minute = left.tokens != null && left.per_minute ? left.tokens / left.per_minute : 1;
  const words =
    (left.per_day ? `${left.requests} of ${left.per_day} requests left today` : `${left.used ?? 0} requests today; the daily limit shows once the provider names it`) +
    (left.tokens != null && left.per_minute ? ` · ${k(left.tokens)} of ${k(left.per_minute)} tokens this minute` : "") +
    (left.requests != null && left.per_day != null && left.requests < left.per_day ? ` · all back ${new Date(left.full_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : "");
  return { share: Math.max(0, Math.min(1, day, minute)), words };
}

/** The figure beside a model: requests left today, or (its limit not known yet) how many it has made today. */
const leftWords = (left: Left) => (left.per_day ? `${left.requests} left` : `${left.used ?? 0} today`);

/** A small usage donut: the filled part is what's left (a gas gauge). */
function LeftDonut({ left, size = 14 }: { left: Left; size?: number }) {
  const { share, words } = leftOf(left);
  return (
    <span className="inline-flex shrink-0" title={words} aria-label={words}>
      <RingGauge total={1} segments={[{ value: share, color: "var(--color-foreground)" }]} size={size} strokeWidth={Math.max(2, size / 6)} label="" />
    </span>
  );
}

/** The picker's button: where the chosen model runs (its donut for a cloud one, a monitor for this computer), its
 *  name, and for a cloud one the requests left today. */
function ModelChip({ b }: { b: Backend | undefined }) {
  if (!b) return <span className="text-muted-foreground">Model</span>;
  return (
    <span className="flex min-w-0 items-center gap-2">
      {b.left?.per_day ? <LeftDonut left={b.left} size={16} /> : <Icon name={b.private ? "monitor" : "cloud"} size="sm" className="text-muted-foreground" />}
      <span className="truncate font-medium text-foreground">{short(b.model)}</span>
      <ProviderName b={b} />
      {b.left && <span className="shrink-0 tabular-nums text-muted-foreground">{leftWords(b.left)}</span>}
    </span>
  );
}

/** Where a model runs, as a word ("local", "Groq"), with the provider's mark before it when there is one. */
function ProviderName({ b }: { b: Backend }) {
  const Logo = PROVIDER_LOGOS[b.provider];
  return (
    <span className="flex shrink-0 items-center gap-1 text-muted-foreground">
      {Logo && <Logo />}
      {b.group === "On this computer" ? "local" : b.group}
    </span>
  );
}

/** A card as the window can show it: the card itself, or, when this build doesn't know its kind (the agent is newer
 *  than the window) or it doesn't check out, a line saying so, never nothing (an old window dropped every new kind of
 *  card silently, 2026-12-20). */
function readable(raw: unknown): AgentCard {
  const r = parseCard(raw);
  if ("card" in r) return r.card;
  const o = (raw && typeof raw === "object" ? raw : {}) as { id?: unknown; kind?: unknown };
  const id = typeof o.id === "string" && o.id ? o.id : `bad-${Math.random().toString(36).slice(2)}`;
  const unknown = r.error.startsWith("unknown kind");
  return {
    kind: "result", id, tool: "assistant", args: [], ok: false,
    output: unknown ? `This window can't show a '${String(o.kind)}' card yet: it runs an older build. Restart the Assistant to update it.`
      : `A card couldn't be shown (${r.error}).`,
  } as AgentCard;
}

/** A model's name as shown: the last part of a long Hugging Face path (hf.co/user/Name-GGUF:Q4 → Name-GGUF:Q4). */
const short = (model: string) => model.split("/").pop() ?? model;

/** Put a card into a message: a card with the same id is replaced (an approval that got its answer). */
const upsert = (cards: AgentCard[] = [], card: AgentCard) =>
  cards.some((c) => c.id === card.id) ? cards.map((c) => (c.id === card.id ? card : c)) : [...cards, card];

/** A reply's text and cards, in the order they came (cards sit where they fell in the text). */
function Reply({ msg, onAction }: { msg: Shown; onAction: (a: AgentCardAction) => Promise<void> }) {
  const cards = msg.cards ?? [];
  const at = (c: AgentCard) => Math.min(msg.marks?.[c.id] ?? msg.text.length, msg.text.length);
  const cuts = [...new Set(cards.map(at))].sort((a, b) => a - b);
  const parts: { text: string; cards: AgentCard[] }[] = [];
  let from = 0;
  for (const cut of cuts) {
    parts.push({ text: msg.text.slice(from, cut), cards: cards.filter((c) => at(c) === cut) });
    from = cut;
  }
  parts.push({ text: msg.text.slice(from), cards: [] });
  return (
    <>
      {parts.map((p, i) => (
        <div key={i} className="contents">
          {p.text.trim() && <Markdown>{p.text.trim()}</Markdown>}
          {!!p.cards.length && <AgentCards className="my-2" cards={p.cards} onAction={onAction} />}
        </div>
      ))}
    </>
  );
}

function Chat() {
  const { push } = useToast();
  const [list, setList] = useState<ConversationInfo[]>([]);
  const [current, setCurrent] = useState<string>(NEW);
  // each conversation's messages, by id ("" = the one not yet started)
  const [byId, setById] = useState<Record<string, Shown[]>>({ [NEW]: [] });
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  const [down, setDown] = useState<string | null>(null);
  // which model answers: kept per conversation by the service; output that must stay on this machine always goes
  // to the local one, whatever is picked here
  const [backends, setBackends] = useState<Backend[]>([]);
  const [model, setModel] = useState("");
  /** The open request's checklist and who has it now (the agent's `work` and `handup` events), by conversation. */
  const [plan, setPlan] = useState<Record<string, { work: Work; by?: string }>>({});
  const [fallback, setFallback] = useState("");
  // a conversation keeps the name it was given; "local"/"groq" (older ones, the default) mean that provider's first
  const full = (name: string) => backends.find((b) => b.name === name)?.name ?? backends.find((b) => b.provider === name)?.name ?? name;
  // the list, with what's left of each cloud model: at start, when the dropdown opens, and after each reply
  const loadBackends = useCallback(async (first = false) => {
    try {
      const r = await agentResult<{ backends: Backend[]; default: string }>({ op: "backends" });
      setBackends(r.backends);
      if (first) {
        const d = r.backends.find((b) => b.name === r.default || b.provider === r.default)?.name ?? r.backends[0]?.name ?? "";
        setModel(d);
        setFallback(d);
      }
    } catch {
      /* the service is down: the banner says so */
    }
  }, []);
  useEffect(() => void loadBackends(true), [loadBackends]);

  const refresh = useCallback(async () => {
    try {
      const r = await agentResult<{ conversations: ConversationInfo[] }>({ op: "conversations" });
      setList(r.conversations);
      setDown(null);
    } catch (e) {
      setDown(String(e instanceof Error ? e.message : e));
    }
  }, []);
  useEffect(() => void refresh(), [refresh]);

  // open the conversation asked for: `assistant --conversation ID` (first launch) or a later launch's event
  const [wanted, setWanted] = useState<string | null>(null);
  useEffect(() => {
    if (!("__TAURI_INTERNALS__" in window)) return;
    void invoke<string | null>("open_target").then((id) => id && setWanted(id)).catch(() => {});
    const off = listen<string>("open-conversation", (e) => setWanted(e.payload));
    return () => void off.then((f) => f());
  }, []);

  const open = async (id: string) => {
    setCurrent(id);
    if (id === NEW) return setModel(fallback);
    try {
      const r = await agentResult<{ conversation: { shown: Shown[]; backend?: string } }>({ op: "load", id });
      setModel(r.conversation.backend ? full(r.conversation.backend) : fallback);
      if (byId[id]) return;
      setById((m) => ({ ...m, [id]: r.conversation.shown.map((x) => (x.cards ? { ...x, cards: x.cards.map(readable) } : x)) }));
    } catch (e) {
      push({ title: "Couldn't open it", body: String(e), tone: "bad" });
    }
  };

  useEffect(() => {
    if (!wanted) return;
    const id = list.find((c) => c.id === wanted || c.id.startsWith(wanted))?.id ?? wanted;
    setWanted(null);
    void open(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted]);

  const edit = (id: string, f: (msgs: Shown[]) => Shown[]) => setById((m) => ({ ...m, [id]: f(m[id] ?? []) }));
  const editLast = (id: string, f: (msg: Shown) => Shown) =>
    edit(id, (msgs) => (msgs.length ? [...msgs.slice(0, -1), f(msgs[msgs.length - 1])] : msgs));

  const send = async (text: string) => {
    // Each turn keeps its own conversation id (a local, never shared): turns in two conversations at once, or the
    // owner switching away mid-turn, never write into each other. A new conversation gets a temporary key at once,
    // renamed to its real id when the service sends it.
    const fresh = current === NEW;
    let id = fresh ? `new-${Date.now()}-${Math.random().toString(36).slice(2, 6)}` : current;
    if (fresh) {
      const temp = id;
      setById((m) => ({ ...m, [temp]: [], [NEW]: [] }));
      setCurrent(temp);
    }
    edit(id, (msgs) => [...msgs, { role: "user", text }, { role: "assistant", text: "", cards: [] }]);
    setBusy((b) => ({ ...b, [id]: true }));
    try {
      await agent({ op: "send", text, ...(model ? { backend: model } : {}), ...(fresh ? {} : { conversation: id }) }, (e) => {
        if (e.event === "conversation" && id !== e.id) {
          const temp = id;
          id = e.id;
          setById(({ [temp]: msgs, ...rest }) => ({ ...rest, [e.id]: msgs ?? [] }));
          setBusy(({ [temp]: _gone, ...rest }) => ({ ...rest, [e.id]: true }));
          setCurrent((c) => (c === temp ? e.id : c));
        } else if (e.event === "text") {
          editLast(id, (msg) => ({ ...msg, text: msg.text + e.delta }));
        } else if (e.event === "card") {
          const c = readable(e.card);
          editLast(id, (msg) => ({
            ...msg,
            cards: upsert(msg.cards, c),
            marks: { [c.id]: e.at ?? msg.text.length, ...msg.marks },
          }));
        } else if (e.event === "work") {
          setPlan((p) => ({ ...p, [id]: { by: p[id]?.by, work: e.work } }));
        } else if (e.event === "handup") {
          setPlan((p) => (p[id] ? { ...p, [id]: { ...p[id], by: e.to } } : p));
        } else if (e.event === "error") {
          editLast(id, (msg) => ({ ...msg, error: e.message }));
        }
      });
    } catch (e) {
      editLast(id, (msg) => ({ ...msg, error: String(e) }));
    } finally {
      setBusy((b) => ({ ...b, [id]: false }));
      void refresh();
      void loadBackends();
    }
  };

  const onAction = async (a: AgentCardAction) => {
    if (a.type === "approve" || a.type === "deny") {
      const r = await agentResult<{ status: string; reason?: string }>({ op: "answer", card: a.id, answer: a.type });
      if (r.status !== "ok") {
        push({ title: "Not answered", body: r.reason, tone: "bad" });
        throw new Error(r.reason);
      }
      // the card itself changes when the agent hears the answer (its turn is still streaming)
    } else if (a.type === "undo") {
      const r = await agentResult<{ status: string; reason?: string; card?: AgentCard }>({ op: "undo", conversation: current, card: a.id });
      if (r.status !== "ok" || !r.card) {
        push({ title: "Couldn't undo it", body: r.reason ?? r.status, tone: "bad" });
        throw new Error(r.reason);
      }
      edit(current, (msgs) => msgs.map((m) => (m.cards?.some((c) => c.id === a.id) ? { ...m, cards: upsert(m.cards, r.card!) } : m)));
      push({ title: "Undone", tone: "good" });
    } else if (a.type === "open" && a.app === "assistant") {
      // a conversation of this window's own (a hand-off the agent took): open it here
      await open(a.target);
    } else if (a.type === "open") {
      await call("open_app", { app: a.app, target: a.target }).catch((e) => {
        push({ title: "Couldn't open it", body: String(e), tone: "bad" });
        throw e;
      });
    } else if (a.type === "check") {
      // a task in a tasks card checked off (or back on): saved in the planner; a failed save puts the check back
      await call("planner_done", { taskId: a.taskId, done: a.done }).catch((e) => {
        push({ title: a.done ? "Couldn't check it off" : "Couldn't reopen it", body: String(e), tone: "bad" });
        throw e;
      });
    } else if (a.type === "answer" && (a.id.startsWith("build-") || a.id.startsWith("svc-") || a.id.startsWith("act-"))) {
      // a build card's Restart apps or Roll back (a rollback asks for your OK through agentd's notification); a
      // service card's Restart or Start (a system service asks for your OK the same way); a theme picked from the
      // themes card, Stop on a recording (act-…)
      const r = await agentResult<{ status: string; reason?: string; answer?: string; card?: AgentCard; added?: AgentCard }>({
        op: "build_answer",
        conversation: current,
        card: a.id,
        value: a.value,
      });
      if (r.status !== "ok") {
        push({ title: "Not done", body: r.reason, tone: "bad" });
        throw new Error(r.reason);
      }
      edit(current, (msgs) =>
        msgs.map((m) => {
          if (!m.cards?.some((c) => c.id === a.id)) return m;
          let cards = r.card ? upsert(m.cards, r.card) : m.cards;
          if (r.added) {
            const at = cards.findIndex((c) => c.id === a.id) + 1;
            cards = [...cards.slice(0, at), r.added, ...cards.slice(at)];
          }
          return { ...m, cards };
        }),
      );
      push({ title: r.answer ?? "Done", tone: "good" });
    } else if (a.type === "answer" && a.id.startsWith("code-")) {
      // a coding job's choice: Accept (commit onto the repo's branch), Discard, or Hand to Claude
      const r = await agentResult<{ status: string; reason?: string; answer?: string; card?: AgentCard }>({
        op: "code_answer",
        conversation: current,
        card: a.id,
        value: a.value,
      });
      if (r.status !== "ok") {
        push({ title: "Not done", body: r.reason, tone: "bad" });
        throw new Error(r.reason);
      }
      if (r.card) edit(current, (msgs) => msgs.map((m) => (m.cards?.some((c) => c.id === a.id) ? { ...m, cards: upsert(m.cards, r.card!) } : m)));
      push({ title: r.answer ?? "Done", tone: "good" });
    } else if (a.type === "cancel" && a.id.startsWith("code-")) {
      const r = await agentResult<{ status: string; reason?: string }>({ op: "code_cancel", card: a.id });
      if (r.status !== "ok") {
        push({ title: "Couldn't stop it", body: r.reason, tone: "bad" });
        throw new Error(r.reason);
      }
    } else {
      push({ title: "Not yet", body: "the agent can't take that answer yet" });
    }
  };

  const msgs = byId[current] ?? [];
  const working = !!busy[current];

  // A build card whose job may still run, with no turn streaming it (the build restarted the agent, or the
  // conversation was opened later): ask the agent for it every two seconds until it has finished.
  const liveBuilds = working ? [] : msgs.flatMap((m) => m.cards ?? []).filter((c) => c.kind === "build" && (c.state === "queued" || c.state === "running")).map((c) => c.id);
  const liveKey = liveBuilds.join(" ");
  useEffect(() => {
    if (!liveKey || current === NEW) return;
    const conv = current;
    const t = setInterval(() => {
      for (const id of liveKey.split(" ")) {
        void agentResult<{ status: string; card?: unknown }>({ op: "build", conversation: conv, card: id })
          .then((r) => {
            const p = r.card ? parseCard(r.card) : null;
            if (p && "card" in p) edit(conv, (ms) => ms.map((m) => (m.cards?.some((c) => c.id === id) ? { ...m, cards: upsert(m.cards, p.card) } : m)));
          })
          .catch(() => {}); // the agent is restarting: next time
      }
    }, 2000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liveKey, current]);
  const title = list.find((c) => c.id === current)?.title ?? "New conversation";

  return (
    <AppShell
      mobileTitle={title}
      sidebar={
        <ResizableSidebar storageKey="assistant" defaultWidth={240}>
          <SidebarHeader>
            <NavItem icon="plus" active={current === NEW} onClick={() => setCurrent(NEW)}>New conversation</NavItem>
          </SidebarHeader>
          <SidebarSection>
            {list.map((c) => (
              <NavItem key={c.id} icon="message-square" active={c.id === current} onClick={() => void open(c.id)} title={c.title}>
                <span className="truncate">{c.title}</span>
              </NavItem>
            ))}
          </SidebarSection>
        </ResizableSidebar>
      }
    >
      <main className="flex h-full min-w-0 flex-col" data-help={chatHelp.id}>
        {down && <div className="border-b border-border px-4 py-2 text-sm text-bad">{down}</div>}
        <ChatLog className="min-h-0 flex-1" repinOn={msgs.length}>
          <div className="flex w-full flex-col gap-3 p-4">
            {msgs.length === 0 && (
              <div className="flex flex-col gap-3 pt-[15vh]">
                <p className="text-muted-foreground">Ask about this computer, or ask it to do something. Anything that changes the system shows you its plan first.</p>
                <ChatSuggestions items={SUGGESTIONS} onPick={(s) => void send(s)} stacked />
              </div>
            )}
            {msgs.map((m, i) =>
              m.role === "user" ? (
                <ChatMessage key={i} role="user">{m.text}</ChatMessage>
              ) : (
                <ChatMessage key={i} role="assistant" className="max-w-none self-stretch">
                  <Reply msg={m} onAction={onAction} />
                  {working && i === msgs.length - 1 && (m.text || m.cards?.length ? (
                    <ChatThinking label={m.cards?.some((c) => c.kind === "approval" && c.state === "waiting") ? "Waiting for your OK…" : "Working…"} />
                  ) : <ChatThinking />)}
                  {m.error && <ChatError message={m.error} />}
                </ChatMessage>
              ),
            )}
          </div>
        </ChatLog>
        {plan[current] && plan[current].work.done_when.length > 1 && (working || plan[current].work.left.length > 0) && (
          <ul className="mx-4 mb-2 flex flex-col gap-1 border border-border px-3 py-2 text-xs" aria-label="This request's parts">
            {plan[current].work.done_when.map((d) => (
              <li key={d.part} className={d.done ? "flex items-center gap-2 text-muted-foreground" : "flex items-center gap-2"}>
                <Icon name={d.done ? "check" : "circle"} />
                <span className="truncate">{d.part}</span>
              </li>
            ))}
            {plan[current].by && <li className="text-muted-foreground">Handed to {plan[current].by}</li>}
          </ul>
        )}
        <div className="w-full p-4 pt-0">
          <ChatComposer onSend={(t) => void send(t)} busy={working} placeholder="Ask, or tell it what to do…" />
          {backends.length > 1 && (
            <div className="flex items-center gap-2 pt-2 text-xs text-muted-foreground" data-help={chatHelp.id}>
              <Select value={model} onValueChange={setModel} onOpenChange={(o) => o && void loadBackends()}>
                <SelectTrigger className="h-8 w-auto min-w-48 max-w-96 gap-2 border-border bg-transparent px-2 text-xs hover:bg-accent" aria-label="Model">
                  <ModelChip b={backends.find((b) => b.name === model)} />
                </SelectTrigger>
                <SelectContent>
                  {[...new Set(backends.map((b) => b.group))].map((g) => (
                    <SelectGroup key={g}>
                      <SelectLabel>
                        {(() => {
                          const Logo = PROVIDER_LOGOS[backends.find((b) => b.group === g)!.provider];
                          return Logo ? (
                            <span className="flex items-center gap-1.5">
                              <Logo />
                              {g}
                            </span>
                          ) : (
                            g
                          );
                        })()}
                      </SelectLabel>
                      {backends.filter((b) => b.group === g).map((b) => (
                        <SelectItem key={b.name} value={b.name} disabled={!b.ready}>
                          <span className="flex min-w-0 items-center">
                            <span className={b.left ? "min-w-28 truncate" : "truncate"}>
                              {short(b.model)}
                              {!b.ready && b.why ? ` (${b.why})` : ""}
                            </span>
                            {b.left && (
                              <span className="ml-auto flex shrink-0 items-center gap-1.5 pl-3 text-xs tabular-nums text-muted-foreground">
                                {b.left.per_day ? <LeftDonut left={b.left} /> : null}
                                {b.left.per_day ? b.left.requests : `${b.left.used ?? 0} today`}
                              </span>
                            )}
                          </span>
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  ))}
                </SelectContent>
              </Select>
              <span className="truncate">
                {backends.find((b) => b.name === model)?.private
                  ? "on this computer"
                  : "in the cloud: anything private is answered on this computer instead"}
              </span>
            </div>
          )}
        </div>
      </main>
    </AppShell>
  );
}

export function App() {
  return (
    <ToastProvider>
      <TooltipProvider>
        <RefProvider resolve={resolveRef} onOpen={openRef}>
          <Chat />
        </RefProvider>
      </TooltipProvider>
    </ToastProvider>
  );
}
