"use client";

import { useEffect, useState } from "react";
import { AlertTriangle } from "lucide-react";

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  requireText?: string;
  reason?: {
    label: string;
    placeholder?: string;
    defaultValue?: string;
    minLength?: number;
  };
  busy?: boolean;
  onConfirm: (reason?: string) => void | Promise<void>;
  onCancel: () => void;
}

/**
 * Shared confirmation for destructive actions. No ERP record is changed until
 * the user explicitly confirms; high-blast-radius actions can require typing
 * an exact phrase.
 */
export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  requireText,
  reason,
  busy = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const [typed, setTyped] = useState("");
  const [reasonValue, setReasonValue] = useState(reason?.defaultValue ?? "");

  useEffect(() => {
    if (!open) {
      setTyped("");
      setReasonValue(reason?.defaultValue ?? "");
    }
  }, [open, reason?.defaultValue]);

  if (!open) return null;

  const canConfirm =
    (!requireText || typed.trim() === requireText) &&
    (!reason || reasonValue.trim().length >= (reason.minLength ?? 1));

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/50 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="confirm-dialog-title"
        className="w-full max-w-md rounded-2xl border border-border bg-card p-5 text-card-foreground shadow-2xl"
      >
        <div className="flex items-start gap-3">
          <span className="mt-0.5 rounded-full bg-red-500/10 p-2 text-red-600 dark:text-red-400">
            <AlertTriangle className="h-4 w-4" />
          </span>
          <div className="min-w-0 flex-1">
            <h3 id="confirm-dialog-title" className="text-base font-bold text-foreground">
              {title}
            </h3>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{description}</p>
            {requireText && (
              <div className="mt-4">
                <label className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                  Type <span className="font-mono text-foreground">{requireText}</span> to continue
                </label>
                <input
                  value={typed}
                  onChange={(e) => setTyped(e.target.value)}
                  autoFocus
                  className="mt-1.5 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground outline-none focus:border-primary"
                  placeholder={requireText}
                />
              </div>
            )}
            {reason && (
              <div className="mt-4">
                <label
                  htmlFor="confirm-dialog-reason"
                  className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground"
                >
                  {reason.label}
                </label>
                <textarea
                  id="confirm-dialog-reason"
                  rows={3}
                  value={reasonValue}
                  onChange={(e) => setReasonValue(e.target.value)}
                  className="mt-1.5 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground outline-none focus:border-primary"
                  placeholder={reason.placeholder}
                />
              </div>
            )}
          </div>
        </div>

        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="rounded-lg border border-border bg-background px-3.5 py-2 text-xs font-semibold text-foreground hover:bg-muted disabled:opacity-50"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            onClick={() => void onConfirm(reasonValue)}
            disabled={!canConfirm || busy}
            className="rounded-lg bg-red-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busy ? "Working..." : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
