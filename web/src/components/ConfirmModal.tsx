import { useEffect, useRef } from "react";
import Logo from "./Logo";

type Props = {
  open: boolean;
  value: string;
  kind: "phone" | "email";
  loading: boolean;
  onCancel: () => void;
  onConfirm: () => void;
};

export default function ConfirmModal({
  open,
  value,
  kind,
  loading,
  onCancel,
  onConfirm,
}: Props) {
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !loading) onCancel();
    };
    document.addEventListener("keydown", onKey);
    cancelRef.current?.focus();
    return () => document.removeEventListener("keydown", onKey);
  }, [open, loading, onCancel]);

  if (!open) return null;

  const isPhone = kind === "phone";
  const title = isPhone ? "Is this your number?" : "Is this your email?";
  const editLabel = isPhone ? "Edit Number" : "Edit Email";

  return (
    <div className="modal-backdrop" onClick={loading ? undefined : onCancel}>
      <div
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="modal-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-handle" aria-hidden />

        <div className="modal-icon" aria-hidden>
          <div className="modal-icon-circle">
            <Logo />
          </div>
          <span className="modal-shield">
            <svg viewBox="0 0 24 24" width="16" height="16">
              <path
                d="M12 2l8 3v6c0 5-3.5 9-8 11-4.5-2-8-6-8-11V5l8-3z"
                fill="#0099FF"
              />
              <path
                d="M9.5 12.5l1.8 1.8 3.2-3.6"
                fill="none"
                stroke="#fff"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </span>
        </div>

        <h2 id="modal-title" className="modal-title">
          {title}
        </h2>
        <p className="modal-text">
          We'll send a verification code to
        </p>
        <p className="modal-value">{value}</p>

        <button
          className="modal-btn modal-btn--primary"
          onClick={onConfirm}
          disabled={loading}
        >
          {loading ? <span className="spinner" aria-hidden /> : "Yes, Continue"}
        </button>

        <button
          ref={cancelRef}
          className="modal-btn modal-btn--ghost"
          onClick={onCancel}
          disabled={loading}
        >
          {editLabel}
        </button>
      </div>
    </div>
  );
}
