import { useEffect, useState } from "react";
import Logo from "./components/Logo";
import ConfirmModal from "./components/ConfirmModal";
import CountryPicker from "./components/CountryPicker";
import ThemeToggle from "./components/ThemeToggle";
import VerificationCode from "./components/VerificationCode";
import Username from "./components/Username";
import Chat from "./components/Chat";
import { ApiError, completeSignUp, signOut, startSignIn, verifyCode } from "./lib/api";
import { clearSession, loadSession, saveSession } from "./lib/session";
import { countries } from "./data/countries";
import type { Country } from "./data/countries";
import "./index.css";

type Tab = "phone" | "email";
type Step = "form" | "code" | "username" | "chat";

function messageOf(error: unknown) {
  return error instanceof ApiError ? error.message : "Something went wrong. Please try again.";
}

export default function App() {
  const [session, setSession] = useState(loadSession);
  const [step, setStep] = useState<Step>(session ? "chat" : "form");
  const [tab, setTab] = useState<Tab>("phone");
  const [darkMode, setDarkMode] = useState(() => {
    try {
      return window.localStorage.getItem("lynk-theme") === "dark";
    } catch {
      return false;
    }
  });

  useEffect(() => {
    document.documentElement.dataset.theme = darkMode ? "dark" : "light";
    try {
      window.localStorage.setItem("lynk-theme", darkMode ? "dark" : "light");
    } catch {
      // Theme still works for this session when storage is unavailable.
    }
  }, [darkMode]);

  const [country, setCountry] = useState<Country>(
    () => countries.find((c) => c.code === "NG") ?? countries[0],
  );
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [modalOpen, setModalOpen] = useState(false);
  const [starting, setStarting] = useState(false);
  const [challengeId, setChallengeId] = useState<string | null>(null);
  const [verifyBusy, setVerifyBusy] = useState(false);
  const [codeError, setCodeError] = useState("");
  const [codeErrorKey, setCodeErrorKey] = useState(0);
  const [ticket, setTicket] = useState<string | null>(null);
  const [signupBusy, setSignupBusy] = useState(false);
  const [usernameError, setUsernameError] = useState("");
  const [formError, setFormError] = useState("");

  const value = tab === "phone" ? `${country.dialCode} ${phone}`.trim() : email;
  const canContinue = tab === "phone" ? phone.trim().length >= 7 : email.includes("@");

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!canContinue) return;
    setFormError("");
    setModalOpen(true);
  }

  async function handleConfirm() {
    if (starting) return;
    setStarting(true);
    try {
      const challenge = await startSignIn(value, tab);
      setChallengeId(challenge.challenge_id);
      setCodeError("");
      setModalOpen(false);
      setStep("code");
    } catch (error) {
      setModalOpen(false);
      setFormError(messageOf(error));
    } finally {
      setStarting(false);
    }
  }

  function handleCancel() {
    if (starting) return;
    setModalOpen(false);
  }

  async function handleVerify(code: string) {
    if (!challengeId || verifyBusy) return;
    setVerifyBusy(true);
    setCodeError("");
    try {
      const result = await verifyCode(challengeId, code);
      if (result.status === "authenticated") {
        const next = { user: result.user, tokens: result.tokens };
        saveSession(next);
        setSession(next);
        setStep("chat");
        return;
      }
      setTicket(result.ticket);
      setUsernameError("");
      setStep("username");
    } catch (error) {
      setCodeError(messageOf(error));
      setCodeErrorKey((key) => key + 1);
    } finally {
      setVerifyBusy(false);
    }
  }

  /** A new code for the same number/email also replaces the challenge. */
  async function handleResend() {
    setCodeError("");
    try {
      const challenge = await startSignIn(value, tab);
      setChallengeId(challenge.challenge_id);
    } catch (error) {
      setCodeError(messageOf(error));
    }
  }

  async function handleUsername(username: string) {
    if (!ticket || signupBusy) return;
    setSignupBusy(true);
    setUsernameError("");
    try {
      const result = await completeSignUp(ticket, username);
      const next = { user: result.user, tokens: result.tokens };
      saveSession(next);
      setSession(next);
      setStep("chat");
    } catch (error) {
      setUsernameError(messageOf(error));
    } finally {
      setSignupBusy(false);
    }
  }

  /** Going back needs a fresh challenge: the verified one has been used. */
  async function handleBackToCode() {
    await handleResend();
    setStep("code");
  }

  function handleLogout() {
    const refreshToken = session?.tokens.refreshToken;
    if (refreshToken) void signOut(refreshToken);
    clearSession();
    setSession(null);
    setChallengeId(null);
    setTicket(null);
    setPhone("");
    setEmail("");
    setFormError("");
    setCodeError("");
    setUsernameError("");
    setStep("form");
  }

  if (step === "chat" && session) {
    return (
      <div className="app app--chat">
        <ThemeToggle darkMode={darkMode} onToggle={() => setDarkMode((c) => !c)} />
        <Chat user={session.user} onLogout={handleLogout} />
        <div className="home-indicator" />
      </div>
    );
  }

  if (step === "username") {
    return (
      <div className="app">
        <ThemeToggle darkMode={darkMode} onToggle={() => setDarkMode((c) => !c)} />
        <Username
          onBack={handleBackToCode}
          onSubmit={handleUsername}
          busy={signupBusy}
          error={usernameError}
        />
        <div className="home-indicator" />
      </div>
    );
  }

  if (step === "code") {
    return (
      <div className="app">
        <ThemeToggle darkMode={darkMode} onToggle={() => setDarkMode((c) => !c)} />
        <VerificationCode
          value={value}
          onBack={() => {
            setChallengeId(null);
            setCodeError("");
            setStep("form");
          }}
          onVerify={handleVerify}
          onResend={handleResend}
          busy={verifyBusy}
          error={codeError}
          errorKey={codeErrorKey}
        />
        <div className="home-indicator" />
      </div>
    );
  }

  return (
    <div className="app">
      <header className="header">
        <ThemeToggle darkMode={darkMode} onToggle={() => setDarkMode((c) => !c)} />
        <Logo />
        <div className="app-name">
          <span className="lynk">Lynk</span>
          <span className="chat">Chat</span>
        </div>
        <div className="tagline">Connect. Chat. Share.</div>
      </header>

      <form className="form" onSubmit={handleSubmit} noValidate>
        <div className="tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "phone"}
            className={`tab ${tab === "phone" ? "active" : ""}`}
            onClick={() => setTab("phone")}
          >
            Phone Number
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "email"}
            className={`tab ${tab === "email" ? "active" : ""}`}
            onClick={() => setTab("email")}
          >
            Email
          </button>
        </div>

        {tab === "phone" ? (
          <div className="input-group">
            <CountryPicker value={country} onChange={setCountry} />
            <input
              className="phone-input"
              type="tel"
              inputMode="numeric"
              autoComplete="tel"
              placeholder="Enter your phone number"
              value={phone}
              onChange={(e) => setPhone(e.target.value.replace(/[^0-9]/g, ""))}
            />
          </div>
        ) : (
          <div className="input-group">
            <input
              className="phone-input email-input"
              type="email"
              autoComplete="email"
              placeholder="Enter your email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>
        )}

        <button
          type="submit"
          className="continue-btn"
          disabled={!canContinue || starting}
        >
          Continue
        </button>

        {formError && (
          <p className="form-error" role="alert">
            {formError}
          </p>
        )}
      </form>

      <div className="home-indicator" />

      <ConfirmModal
        open={modalOpen}
        value={value}
        kind={tab}
        loading={starting}
        onCancel={handleCancel}
        onConfirm={handleConfirm}
      />
    </div>
  );
}
