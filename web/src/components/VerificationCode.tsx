import { useEffect, useRef, useState } from "react";
import Logo from "./Logo";

const LENGTH = 6;
const RESEND_SECONDS = 56;

type Props = {
  value: string;
  onBack: () => void;
};

function formatTime(total: number) {
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

export default function VerificationCode({ value, onBack }: Props) {
  const [digits, setDigits] = useState<string[]>(Array(LENGTH).fill(""));
  const [seconds, setSeconds] = useState(RESEND_SECONDS);
  const [status, setStatus] = useState("");
  const inputs = useRef<Array<HTMLInputElement | null>>([]);

  useEffect(() => {
    inputs.current[0]?.focus();
  }, []);

  useEffect(() => {
    if (seconds <= 0) return;
    const timer = window.setTimeout(() => setSeconds((current) => current - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [seconds]);

  const code = digits.join("");
  const complete = code.length === LENGTH;

  function fillFrom(index: number, raw: string) {
    const chars = raw.replace(/\D/g, "");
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
    if (!complete) return;
    setStatus("Code verified. Welcome to LynkChat.");
  }

  function handleResend() {
    setDigits(Array(LENGTH).fill(""));
    setSeconds(RESEND_SECONDS);
    setStatus("");
    inputs.current[0]?.focus();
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

        <button type="submit" className="continue-btn otp-continue" disabled={!complete}>
          Continue
        </button>

        {status && (
          <div className="sent-note" role="status">
            {status}
          </div>
        )}
      </form>
    </>
  );
}
