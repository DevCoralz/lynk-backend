import { useEffect, useState } from "react";
import Logo from "./components/Logo";
import ConfirmModal from "./components/ConfirmModal";
import CountryPicker from "./components/CountryPicker";
import ThemeToggle from "./components/ThemeToggle";
import VerificationCode from "./components/VerificationCode";
import Username from "./components/Username";
import Chat from "./components/Chat";
import { findAccount, saveAccount } from "./lib/accounts";
import { countries } from "./data/countries";
import type { Country } from "./data/countries";
import "./index.css";

type Tab = "phone" | "email";
type Step = "form" | "code" | "username" | "chat";

export default function App() {
  const [tab, setTab] = useState<Tab>("phone");
  const [step, setStep] = useState<Step>("form");
  const [username, setUsername] = useState("");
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
  const [loading, setLoading] = useState(false);

  const value =
    tab === "phone" ? `${country.dialCode} ${phone}`.trim() : email;
  const canContinue = tab === "phone" ? phone.trim().length >= 7 : email.includes("@");

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!canContinue) return;
    setModalOpen(true);
  }

  function handleConfirm() {
    setLoading(true);
    window.setTimeout(() => {
      setLoading(false);
      setModalOpen(false);
      setStep("code");
    }, 1100);
  }

  function handleCancel() {
    if (loading) return;
    setModalOpen(false);
  }

  // Returning accounts go straight to their chats; new ones pick a username first.
  function handleVerified() {
    const existing = findAccount(value);
    if (existing) {
      setUsername(existing.username);
      setStep("chat");
      return;
    }
    setStep("username");
  }

  function handleUsername(name: string) {
    saveAccount({ identifier: value, username: name });
    setUsername(name);
    setStep("chat");
  }

  function handleLogout() {
    setUsername("");
    setStep("form");
  }

  if (step === "chat") {
    return (
      <div className="app app--chat">
        <ThemeToggle darkMode={darkMode} onToggle={() => setDarkMode((c) => !c)} />
        <Chat username={username} onLogout={handleLogout} />
        <div className="home-indicator" />
      </div>
    );
  }

  if (step === "username") {
    return (
      <div className="app">
        <ThemeToggle darkMode={darkMode} onToggle={() => setDarkMode((c) => !c)} />
        <Username onBack={() => setStep("code")} onSubmit={handleUsername} />
        <div className="home-indicator" />
      </div>
    );
  }

  if (step === "code") {
    return (
      <div className="app">
        <ThemeToggle darkMode={darkMode} onToggle={() => setDarkMode((c) => !c)} />
        <VerificationCode value={value} onBack={() => setStep("form")} onVerified={handleVerified} />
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
          disabled={!canContinue || loading}
        >
          Continue
        </button>
      </form>

      <div className="home-indicator" />

      <ConfirmModal
        open={modalOpen}
        value={value}
        kind={tab}
        loading={loading}
        onCancel={handleCancel}
        onConfirm={handleConfirm}
      />
    </div>
  );
}
