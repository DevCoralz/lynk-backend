import { useEffect, useRef, useState } from "react";

const USERNAME_PATTERN = /^[A-Za-z0-9_]{3,20}$/;

type Props = {
  onBack: () => void;
  onSubmit: (username: string) => void;
  busy: boolean;
  error: string;
};

export default function Username({ onBack, onSubmit, busy, error }: Props) {
  const [value, setValue] = useState("");
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    input.current?.focus();
  }, []);

  const valid = USERNAME_PATTERN.test(value);

  return (
    <>
      <button type="button" className="back-btn" onClick={onBack} aria-label="Back">
        <svg viewBox="0 0 12 20" aria-hidden="true">
          <path d="M10 2 2 10l8 8" />
        </svg>
      </button>

      <form
        className="username-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (valid && !busy) onSubmit(value);
        }}
        noValidate
      >
        <svg className="username-art" viewBox="0 0 120 112" aria-hidden="true">
          <path
            d="M18 46c0-20 19-34 42-34s42 14 42 34v24c0 17-19 29-42 29S18 87 18 70V46z"
            fill="#f2f8fe"
          />
          <g fill="#8ec8f7">
            <circle cx="82" cy="44" r="12.5" />
            <path d="M65 74c1.4-9.6 7.6-14.6 17-14.6S97.6 64.4 99 74z" />
          </g>
          <g fill="#0b8ff0">
            <circle cx="52" cy="42" r="17" />
            <path d="M18 94c2-18 15.6-27.6 34-27.6S84 76 86 94z" />
          </g>
          <g>
            <line x1="98" y1="85" x2="110" y2="97" stroke="#0b8ff0" strokeWidth="7" strokeLinecap="round" />
            <circle cx="84" cy="71" r="19" fill="#fff" stroke="#0b8ff0" strokeWidth="5" />
            <circle cx="84" cy="67" r="5.4" fill="#0b8ff0" />
            <path d="M74.6 80.6c.7-4.6 4-7 9.4-7s8.7 2.4 9.4 7z" fill="#0b8ff0" />
          </g>
        </svg>

        <h1 className="username-title">Choose a Username</h1>
        <p className="username-subtitle">So friends can find you on LynkChat</p>

        <div className="username-field">
          <svg className="username-field-icon" viewBox="0 0 20 20" aria-hidden="true">
            <circle cx="10" cy="6.4" r="3.7" />
            <path d="M2.9 17.6c.7-3.8 3.5-5.8 7.1-5.8s6.4 2 7.1 5.8" />
          </svg>
          <input
            ref={input}
            className="username-input"
            type="text"
            inputMode="text"
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            placeholder="Enter your username"
            aria-label="Username"
            value={value}
            onChange={(event) =>
              setValue(event.target.value.replace(/[^A-Za-z0-9_]/g, "").slice(0, 20))
            }
          />
        </div>

        <p className="username-hint">
          Use letters, numbers and underscores
          <br />
          (e.g. Coralz_Dev)
        </p>

        <button type="submit" className="continue-btn username-continue" disabled={!valid || busy}>
          {busy ? <span className="spinner" aria-hidden /> : "Continue"}
        </button>

        {error && (
          <p className="username-error" role="alert">
            {error}
          </p>
        )}
      </form>
    </>
  );
}
