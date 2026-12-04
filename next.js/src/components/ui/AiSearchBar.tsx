"use client";

import { useCallback, useState, type FormEvent, type KeyboardEvent } from "react";
import { faBolt, faPaperPlane, faSpinner, faWandMagicSparkles, faXmark } from "@fortawesome/free-solid-svg-icons";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import { askAssistant, type AssistantReply } from "@/lib/assistant";
import { Button } from "./Button";
import { cn } from "@/lib/utils";

interface AiSearchBarProps {
  /** Title shown above the input (e.g. "Find vehicle", "Search detections") */
  title?: string;
  /** Placeholder text for the input */
  placeholder?: string;
  /** Called when a search yields URL filter query params (to sync page cards/table) */
  onSearchFilterHref?: (href: string) => void;
  /** Optional callback when the search bar is cleared */
  onClear?: () => void;
  /** Optional CSS className */
  className?: string;
}

export function AiSearchBar({
  title = "Smart Search (Instant + AI)",
  placeholder = 'Type a plate (e.g. ABC-123), "white car today", or ask a question in English / Roman Urdu…',
  onSearchFilterHref,
  onClear,
  className,
}: AiSearchBarProps) {
  const [input, setInput] = useState("");
  const [pending, setPending] = useState(false);
  const [reply, setReply] = useState<AssistantReply | null>(null);

  const send = useCallback(async () => {
    const queryText = input.trim();
    if (!queryText || pending) return;

    setPending(true);

    try {
      const response = await askAssistant(queryText, []);
      if (response.href && onSearchFilterHref && !response.unavailable) {
        onSearchFilterHref(response.href);
      }
      setReply(response);
    } catch (error) {
      setReply({
        text: error instanceof Error ? error.message : "AI search unavailable.",
        results: [],
        total: 0,
        chips: [],
        unavailable: true,
      });
    } finally {
      setPending(false);
    }
  }, [input, pending, onSearchFilterHref]);

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    void send();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void send();
    }
  };

  const clear = useCallback(() => {
    setInput("");
    setReply(null);
    onClear?.();
  }, [onClear]);

  const canSend = input.trim().length > 0 && !pending;

  return (
    <div className={cn("space-y-3", className)}>
      <div className="flex items-center gap-2">
        <span className="text-sm font-medium text-fg">{title}</span>
        {reply && (
          <Button variant="ghost" size="sm" icon={faXmark} onClick={clear} className="h-7 px-2">
            Clear
          </Button>
        )}
      </div>

      <form onSubmit={onSubmit}>
        <div className="rounded-lg border border-line-strong bg-surface p-2 focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/20">
          <div className="flex items-center gap-2">
            <label htmlFor="ai-search-input" className="sr-only">
              {title}
            </label>
            <textarea
              id="ai-search-input"
              rows={1}
              value={input}
              onChange={(event) => setInput(event.target.value)}
              onKeyDown={onKeyDown}
              placeholder={placeholder}
              className="max-h-20 min-h-10 flex-1 resize-none self-center overflow-y-auto border-0 bg-transparent px-2 py-2.5 text-sm leading-5 shadow-none outline-none placeholder:text-muted/70 focus:outline-none focus-visible:outline-none focus:ring-0"
            />
            <Button type="submit" variant="primary" icon={faPaperPlane} disabled={!canSend} aria-label="Run AI search">
              {pending ? (
                <>
                  <FontAwesomeIcon icon={faSpinner} spin className="mr-1" />
                  Searching…
                </>
              ) : (
                "Search"
              )}
            </Button>
          </div>
        </div>
        <p className="mt-1 text-xs text-muted">
          Simple plate/vehicle/date queries filter PostgreSQL instantly; complex questions use Gemini AI.
        </p>
      </form>

      {reply && (
        <div
          role="status"
          aria-live="polite"
          className={cn(
            "rounded-lg border p-3 text-sm transition-opacity",
            reply.unavailable
              ? "border-warning/40 bg-warning/10 text-warning-strong"
              : "border-line bg-subtle",
          )}
        >
          {reply.unavailable ? (
            <div className="flex items-start gap-2">
              <FontAwesomeIcon icon={faSpinner} className="mt-0.5 shrink-0 text-warning" />
              <span>{reply.text}</span>
            </div>
          ) : (
            <>
              <div className="mb-1.5 flex flex-wrap items-center gap-1.5" aria-label="Applied search filters">
                <span
                  className={cn(
                    "inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-semibold",
                    reply.searchMode === "instant"
                      ? "bg-success/15 text-success-strong"
                      : "bg-accent-soft text-accent",
                  )}
                >
                  <FontAwesomeIcon icon={reply.searchMode === "instant" ? faBolt : faWandMagicSparkles} className="text-[10px]" />
                  {reply.searchMode === "instant" ? "Instant DB search" : "AI search"}
                </span>
                {reply.chips && reply.chips.length > 0 && reply.chips.map((chip, idx) => (
                  <span
                    key={`${chip.label}-${idx}`}
                    className="inline-flex items-center gap-1 rounded border border-line bg-surface px-2 py-0.5 text-xs"
                  >
                    <span className="text-muted">{chip.label}:</span>
                    <span className="font-medium text-fg">{chip.value}</span>
                  </span>
                ))}
              </div>
              <p className="text-fg">{reply.text}</p>
            </>
          )}
        </div>
      )}
    </div>
  );
}