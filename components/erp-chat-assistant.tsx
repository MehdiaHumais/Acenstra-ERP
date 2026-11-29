"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import {
  Bot,
  Send,
  X,
  RotateCcw,
  Minimize2,
  Users,
  ShoppingBag,
  Package,
  Layers,
  CheckCircle2,
  HelpCircle,
  ChevronRight,
  ShieldCheck,
} from "lucide-react";
import { cn } from "@/lib/format";

interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  timestamp: string;
}

interface LiveStats {
  totalCustomers: number;
  totalOrders: number;
  totalProducts: number;
  totalLots: number;
  activeRecalls: number;
}

export type ErpChatPersona = "operations" | "executive";

interface LiveCounter {
  key: keyof LiveStats;
  label: string;
  icon: typeof Users;
}

interface ChatPersonaConfig {
  welcome: string;
  reset: string;
  quickPrompts: string[];
  badge: string;
  subtitle: string;
  placeholder: string;
  typing: string;
  counters: LiveCounter[];
}

const PERSONA_CONFIG: Record<ErpChatPersona, ChatPersonaConfig> = {
  operations: {
    welcome:
      "Hello! I am your **Ascentra ERP Assistant**.\n\n" +
      "I have real-time access to the database and system workflows. Ask me anything about our **customers**, **orders**, **inventory stock**, or how any specific feature works!",
    reset: "Chat cleared. What would you like to know about Ascentra ERP or live orders?",
    quickPrompts: [
      "How does this system work?",
      "What are our latest orders?",
      "Who are our active customers?",
      "Are any products expired or expiring soon?",
      "Explain FEFO & cold chain",
      "How does SdI invoicing work?",
    ],
    badge: "Live Grounded",
    subtitle: "Powered by OmniRoute & Real-Time ERP Data",
    placeholder: "Ask how a page works or check orders...",
    typing: "Querying live ERP & OmniRoute...",
    counters: [
      { key: "totalCustomers", label: "Customers", icon: Users },
      { key: "totalOrders", label: "Orders", icon: ShoppingBag },
      { key: "totalProducts", label: "Products", icon: Package },
    ],
  },
  executive: {
    welcome:
      "Hello. I'm your **Executive Copilot**.\n\n" +
      "I brief leadership from live ERP data: **KPIs**, **depletion risk**, **open anomalies**, and **replenishment proposals**. I stay read-only — consequential actions need human approval.",
    reset: "Briefing cleared. Ask for a KPI summary, forecast risk, anomaly review or replenishment proposal.",
    quickPrompts: [
      "Give me the executive KPI brief",
      "Which SKUs have depletion risk?",
      "What needs management review?",
      "What should we reorder?",
      "Show revenue and margin performance",
    ],
    badge: "Read-Only Decision Brief",
    subtitle: "CEO KPIs · Demand Risk · Governance-Ready Proposals",
    placeholder: "Ask for a KPI brief, forecast risk or review queue...",
    typing: "Building a read-only executive brief from live ERP data...",
    counters: [
      { key: "totalOrders", label: "Orders", icon: ShoppingBag },
      { key: "totalCustomers", label: "Customers", icon: Users },
      { key: "totalLots", label: "Lots", icon: Layers },
    ],
  },
};

interface ErpChatAssistantProps {
  mode?: "drawer" | "inline";
  endpoint?: string;
  listenForOpenEvent?: boolean;
  title?: string;
  persona?: ErpChatPersona;
}

export function ErpChatAssistant({
  mode = "drawer",
  endpoint = "/api/v1/ai/assistant",
  listenForOpenEvent = true,
  title = "Ascentra AI Assistant",
  persona = "operations",
}: ErpChatAssistantProps) {
  const config = PERSONA_CONFIG[persona];
  const pathname = usePathname();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const isOpen = mode === "inline" || drawerOpen;
  const [input, setInput] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [liveStats, setLiveStats] = useState<LiveStats | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: "welcome-1",
      role: "assistant",
      content: config.welcome,
      timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
    },
  ]);

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Fetch live system stats when widget opens or mounts
  const fetchLiveStats = async () => {
    try {
      const res = await fetch(endpoint, { credentials: "include" });
      if (!res.ok) return;
      const data = await res.json();
      if (data?.stats) {
        setLiveStats(data.stats);
      }
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    void fetchLiveStats();
  }, [endpoint]);

  // Allow the top header to toggle the assistant drawer. Inline instances do
  // not listen globally, otherwise one event would open every copy on a page.
  useEffect(() => {
    if (mode !== "drawer" || !listenForOpenEvent) return;
    const handler = () => setDrawerOpen(true);
    window.addEventListener("ascentra:open-ai", handler);
    return () => window.removeEventListener("ascentra:open-ai", handler);
  }, [mode, listenForOpenEvent]);

  // A phone assistant sheet must not survive a route change or swallow Escape.
  useEffect(() => {
    if (mode === "drawer") setDrawerOpen(false);
  }, [mode, pathname]);

  useEffect(() => {
    if (mode !== "drawer" || !drawerOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setDrawerOpen(false);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [mode, drawerOpen]);

  useEffect(() => {
    if (mode !== "drawer" || !drawerOpen) return;
    void fetchLiveStats();
    setTimeout(() => inputRef.current?.focus(), 150);
  }, [mode, drawerOpen, endpoint]);

  useEffect(() => {
    if (isOpen) {
      messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [messages, isLoading, isOpen]);

  const handleSend = async (textToSend?: string) => {
    const promptText = (textToSend ?? input).trim();
    if (!promptText || isLoading) return;

    const userMsg: ChatMessage = {
      id: `user-${Date.now()}`,
      role: "user",
      content: promptText,
      timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
    };

    const newMessages = [...messages, userMsg];
    setMessages(newMessages);
    setInput("");
    setIsLoading(true);

    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          messages: newMessages.map((m) => ({ role: m.role, content: m.content })),
        }),
      });

      const data = await res.json().catch(() => ({}));

      if (!res.ok) {
        const message =
          (typeof data?.error === "string" && data.error) ||
          data?.error?.message ||
          `Request failed (${res.status})`;
        if (res.status === 401) {
          await fetch("/api/v1/auth", { method: "POST", credentials: "include" }).catch(() => undefined);
          window.location.assign("/login?reason=session_expired");
          return;
        }
        throw new Error(message);
      }

      if (data?.liveStats) {
        setLiveStats(data.liveStats);
      }

      const botReply =
        data?.reply ||
        "I received your request, but could not retrieve a detailed response from the gateway.";

      setMessages((prev) => [
        ...prev,
        {
          id: `bot-${Date.now()}`,
          role: "assistant",
          content: botReply,
          timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
        },
      ]);
    } catch (err: any) {
      setMessages((prev) => [
        ...prev,
        {
          id: `bot-err-${Date.now()}`,
          role: "assistant",
          content:
            err?.message ||
            "Sorry, I encountered a temporary connection issue reaching the AI gateway. Please try again.",
          timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
        },
      ]);
    } finally {
      setIsLoading(false);
    }
  };

  const clearChat = () => {
    setMessages([
      {
        id: "welcome-reset",
        role: "assistant",
        content: config.reset,
        timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
      },
    ]);
  };

  // Helper to render simple markdown formatting (bold, bullet points, headers)
  const renderFormattedContent = (content: string) => {
    const lines = content.split("\n");
    return lines.map((line, idx) => {
      let trimmed = line.trim();

      // Headers
      if (trimmed.startsWith("### ")) {
        return (
          <h4 key={idx} className="font-semibold text-sm mt-2 mb-1 text-foreground">
            {trimmed.replace(/^###\s+/, "")}
          </h4>
        );
      }
      if (trimmed.startsWith("## ")) {
        return (
          <h3 key={idx} className="font-bold text-base mt-2.5 mb-1.5 text-foreground">
            {trimmed.replace(/^##\s+/, "")}
          </h3>
        );
      }

      // Bullet points
      const isBullet = trimmed.startsWith("• ") || trimmed.startsWith("* ") || trimmed.startsWith("- ");
      if (isBullet) {
        const text = trimmed.replace(/^[•\*\-]\s+/, "");
        return (
          <div key={idx} className="flex items-start gap-1.5 my-0.5 pl-1 text-xs leading-relaxed">
            <span className="text-primary mt-1 text-[8px]">●</span>
            <div>{renderInlineFormatting(text)}</div>
          </div>
        );
      }

      // Ordered list (e.g. 1. 2.)
      const orderedMatch = trimmed.match(/^(\d+)\.\s+(.*)/);
      if (orderedMatch) {
        return (
          <div key={idx} className="flex items-start gap-1.5 my-1 pl-1 text-xs leading-relaxed">
            <span className="font-semibold text-primary min-w-[18px] text-[11px]">{orderedMatch[1]}.</span>
            <div>{renderInlineFormatting(orderedMatch[2])}</div>
          </div>
        );
      }

      // Empty line spacer
      if (!trimmed) {
        return <div key={idx} className="h-1.5" />;
      }

      return (
        <p key={idx} className="my-0.5 text-xs leading-relaxed">
          {renderInlineFormatting(line)}
        </p>
      );
    });
  };

  const renderInlineFormatting = (text: string) => {
    // Process bold **text** and code `code`
    const parts = text.split(/(\*\*.*?\*\*|`.*?`)/g);
    return parts.map((part, i) => {
      if (part.startsWith("**") && part.endsWith("**")) {
        return (
          <strong key={i} className="font-semibold text-foreground">
            {part.slice(2, -2)}
          </strong>
        );
      }
      if (part.startsWith("`") && part.endsWith("`")) {
        return (
          <code key={i} className="rounded bg-muted px-1 py-0.2 font-mono text-[11px] text-primary">
            {part.slice(1, -1)}
          </code>
        );
      }
      return part;
    });
  };

  return (
    <>
      {/* CHATBOT DRAWER / WINDOW */}
      {isOpen && (
        <div
          className={cn(
            "flex flex-col overflow-hidden border border-border bg-card",
            mode === "inline"
              ? "h-[620px] min-h-[520px] w-full rounded-xl shadow-sm"
              : "fixed bottom-[calc(0.5rem+env(safe-area-inset-bottom))] right-2 z-50 h-[calc(100dvh-1rem-env(safe-area-inset-bottom))] w-[calc(100vw-1rem)] max-w-[430px] rounded-2xl shadow-2xl animate-in fade-in slide-in-from-bottom-5 duration-200 sm:bottom-4 sm:right-4 sm:h-[600px] sm:max-h-[calc(100dvh-2rem)] sm:w-[430px] sm:max-w-[calc(100vw-2rem)]"
          )}
        >
          {/* HEADER */}
          <div className="flex items-center justify-between border-b border-border bg-gradient-to-r from-[#061222] to-[#1B3A52] px-4 py-3 text-white">
            <div className="flex items-center gap-2.5">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center">
                <img src="/logo.png" alt="Ascentra Logo" className="h-full w-full object-contain" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-xs font-bold tracking-tight">{title}</h3>
                  <span className="hidden items-center gap-1 rounded-full border border-marine-steelLight/40 bg-marine-steel/30 px-2 py-0.5 text-[9px] font-semibold text-marine-ice sm:inline-flex">
                    <span className="h-1.5 w-1.5 rounded-full bg-marine-steelLight animate-pulse" /> {config.badge}
                  </span>
                </div>
                <p className="text-[10px] text-marine-ice/70">{config.subtitle}</p>
              </div>
            </div>

            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={clearChat}
                title="Clear conversation"
                className="rounded-md p-2 text-white/70 hover:bg-marine-mid/10 hover:text-white transition-colors sm:p-1.5"
              >
                <RotateCcw className="h-4 w-4" />
              </button>
              {mode === "drawer" && (
                <button
                  type="button"
                  onClick={() => setDrawerOpen(false)}
                  title="Close chat"
                  className="rounded-md p-2 text-white/70 hover:bg-marine-mid/10 hover:text-white transition-colors sm:p-1.5"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>
          </div>

          {/* LIVE SYSTEM DATA COUNTERS STRIP */}
          {liveStats && (
            <div className="scrollbar-thin flex items-center gap-3 overflow-x-auto whitespace-nowrap border-b border-border bg-muted/40 px-3.5 py-1.5 text-[11px] text-muted-foreground sm:justify-between sm:gap-0">
              {config.counters.map(({ key, label, icon: CounterIcon }) => (
                <span key={key} className="flex items-center gap-1 font-medium">
                  <CounterIcon className="h-3 w-3 text-primary" /> {liveStats[key]} {label}
                </span>
              ))}
            </div>
          )}

          {/* CHAT MESSAGES SCROLL CONTAINER */}
          <div className="flex-1 overflow-y-auto p-4 space-y-3.5 bg-background/50">
            {messages.map((m) => (
              <div
                key={m.id}
                className={cn(
                  "flex flex-col max-w-[88%]",
                  m.role === "user" ? "ml-auto items-end" : "mr-auto items-start"
                )}
              >
                <div
                  className={cn(
                    "rounded-2xl px-3.5 py-2.5 shadow-sm text-xs leading-relaxed select-text cursor-text break-words",
                    m.role === "user"
                      ? "bg-primary text-primary-foreground rounded-br-none chat-user-bubble"
                      : "bg-card border border-border text-foreground rounded-bl-none shadow-sm chat-bot-bubble"
                  )}
                >
                  {renderFormattedContent(m.content)}
                </div>
                <span className="mt-1 text-[9px] text-muted-foreground px-1">
                  {m.timestamp}
                </span>
              </div>
            ))}

            {/* TYPING INDICATOR */}
            {isLoading && (
              <div className="mr-auto flex items-center gap-2 rounded-2xl bg-card border border-border px-4 py-2.5 shadow-sm">
                <Bot className="h-3.5 w-3.5 text-primary animate-pulse" />
                <span className="text-[11px] text-muted-foreground font-medium">
                  {config.typing}
                </span>
                <span className="flex gap-1">
                  <span className="h-1.5 w-1.5 rounded-full bg-primary animate-bounce [animation-delay:-0.3s]" />
                  <span className="h-1.5 w-1.5 rounded-full bg-primary animate-bounce [animation-delay:-0.15s]" />
                  <span className="h-1.5 w-1.5 rounded-full bg-primary animate-bounce" />
                </span>
              </div>
            )}
            <div ref={messagesEndRef} />
          </div>

          {/* QUICK PROMPT CHIPS */}
          <div className="border-t border-border bg-card/60 px-3 py-2">
            <div className="flex gap-1.5 overflow-x-auto pb-1 no-scrollbar text-[11px]">
              {config.quickPrompts.map((q) => (
                <button
                  key={q}
                  type="button"
                  onClick={() => handleSend(q)}
                  disabled={isLoading}
                  className="whitespace-nowrap rounded-full border border-border bg-background px-2.5 py-1 text-muted-foreground hover:border-primary hover:text-foreground transition-all hover:bg-muted text-[10px]"
                >
                  {q}
                </button>
              ))}
            </div>
          </div>

          {/* INPUT FORM */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleSend();
            }}
            className="border-t border-border bg-card p-3 flex items-center gap-2"
          >
            <input
              ref={inputRef}
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder={config.placeholder}
              disabled={isLoading}
              className="flex-1 rounded-xl border border-border bg-background px-3 py-2 text-xs focus:outline-none focus:ring-1 focus:ring-primary"
            />
            <button
              type="submit"
              disabled={!input.trim() || isLoading}
              className="rounded-xl bg-primary px-3 py-2 text-primary-foreground hover:bg-primary/90 disabled:opacity-50 transition-colors shadow-sm"
              title="Send message"
            >
              <Send className="h-3.5 w-3.5" />
            </button>
          </form>
        </div>
      )}
    </>
  );
}
