import { useEffect, useRef, useState } from "react";
import Logo from "./Logo";

const LENGTH = 6;
const RESEND_SECONDS = 56;

type Props = {
  value: string;
  onBack: () => void;
  onVerify: (code: string) => void;
  onResend: () => Promise<void> | void;
  busy: boolean;
  error: string;
  /** Increments on every rejected code so the boxes clear for another try. */
  errorKey: number;
};

function formatTime(total: number) {
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

export default function VerificationCode({
  value,
  onBack,
  onVerify,
  onResend,
  busy,
  error,
  errorKey,
}: Props) {
  const [digits, setDigits] = useState<string[]>(Array(LENGTH).fill(""));
  const [seconds, setSeconds] = useState(RESEND_SECONDS);
  const inputs = useRef<Array<HTMLInputElement | null>>([]);

  useEffect(() => {
    inputs.current[0]?.focus();
  }, []);

  useEffect(() => {
    if (seconds <= 0) return;
    const timer = window.setTimeout(() => setSeconds((current) => current - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [seconds]);

  // A rejected code should not have to be cleared by hand.
  useEffect(() => {
    if (!errorKey) return;
    setDigits(Array(LENGTH).fill(""));
    inputs.current[0]?.focus();
  }, [errorKey]);

  const code = digits.join("");
  const complete = code.length === LENGTH;

  function fillFrom(index: number, raw: string) {
    let chars = raw.replace(/\D/g, "");
    // Typing into a box that already holds a digit replaces it instead of
    // merging the old and new characters.
    const current = digits[index];
    if (current && chars.length === current.length + 1 && chars.startsWith(current)) {
      chars = chars.slice(current.length);
    }
    if (!chars) {
      setDigits((current) => current.map((digit, i) => (i === index ? "" : digit)));
      return;
    }
    setDigits((current) => {
      const next = [...current];
      chars.split("").forEach((char, offset) => {
        if (index + offset < LENGTH) next[index + offset] = char;
      });
      return next;
    });
    const nextFocus = Math.min(index + chars.length, LENGTH - 1);
    inputs.current[nextFocus]?.focus();
  }

  function handleKeyDown(index: number, event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Backspace" && !digits[index] && index > 0) {
      event.preventDefault();
      inputs.current[index - 1]?.focus();
    }
    if (event.key === "ArrowLeft" && index > 0) inputs.current[index - 1]?.focus();
    if (event.key === "ArrowRight" && index < LENGTH - 1) inputs.current[index + 1]?.focus();
  }

  function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!complete || busy) return;
    onVerify(code);
  }

  function handleResend() {
    setDigits(Array(LENGTH).fill(""));
    setSeconds(RESEND_SECONDS);
    inputs.current[0]?.focus();
    void onResend();
  }

  return (
    <>
      <button type="button" className="back-btn" onClick={onBack} aria-label="Back">
        <svg viewBox="0 0 12 20" aria-hidden="true">
          <path d="M10 2 2 10l8 8" />
        </svg>
      </button>

      <header className="otp-header">
        <Logo />
        <div className="app-name">
          <span className="lynk">Lynk</span>
          <span className="chat">Chat</span>
        </div>
      </header>

      <form className="otp-form" onSubmit={handleSubmit} noValidate>
        <h1 className="otp-title">Enter Verification Code</h1>
        <p className="otp-hint">We've sent a 6-digit code to</p>
        <p className="otp-value">{value}</p>

        <div className="otp-boxes">
          {digits.map((digit, index) => (
            <input
              key={index}
              ref={(element) => {
                inputs.current[index] = element;
              }}
              className="otp-box"
              type="text"
              inputMode="numeric"
              autoComplete={index === 0 ? "one-time-code" : "off"}
              aria-label={`Digit ${index + 1} of ${LENGTH}`}
              maxLength={LENGTH}
              value={digit}
              onChange={(event) => fillFrom(index, event.target.value)}
              onKeyDown={(event) => handleKeyDown(index, event)}
            />
          ))}
        </div>

        <p className="otp-resend">
          {seconds > 0 ? (
            <>
              Resend code in <span className="otp-timer">{formatTime(seconds)}</span>
            </>
          ) : (
            <button type="button" className="otp-resend-btn" onClick={handleResend}>
              Resend code
            </button>
          )}
        </p>

        <button type="submit" className="continue-btn otp-continue" disabled={!complete || busy}>
          {busy ? <span className="spinner" aria-hidden /> : "Continue"}
        </button>

        {error && (
          <p className="otp-error" role="alert">
            {error}
          </p>
        )}
      </form>
    </>
  );
}
