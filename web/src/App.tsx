import { useEffect, useState } from "react";
import Logo from "./components/Logo";
import ConfirmModal from "./components/ConfirmModal";
import CountryPicker from "./components/CountryPicker";
import { countries } from "./data/countries";
import type { Country } from "./data/countries";
import "./index.css";

type Tab = "phone" | "email";

export default function App() {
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
  const [loading, setLoading] = useState(false);
  const [sent, setSent] = useState(false);

  const value =
    tab === "phone" ? `${country.dialCode} ${phone}`.trim() : email;
  const canContinue = tab === "phone" ? phone.trim().length >= 7 : email.includes("@");

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!canContinue) return;
    setSent(false);
    setModalOpen(true);
  }

  function handleConfirm() {
    setLoading(true);
    // OTP flow lands with the onboarding work; simulate the request here.
    window.setTimeout(() => {
      setLoading(false);
      setModalOpen(false);
      setSent(true);
    }, 1100);
  }

  function handleCancel() {
    if (loading) return;
    setModalOpen(false);
  }

  return (
    <div className="app">
      <header className="header">
        <button
          type="button"
          className="theme-toggle"
          onClick={() => setDarkMode((current) => !current)}
          aria-label={darkMode ? "Switch to light mode" : "Switch to dark mode"}
          aria-pressed={darkMode}
          title={darkMode ? "Switch to light mode" : "Switch to dark mode"}
        >
          {darkMode ? (
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <circle cx="12" cy="12" r="4" />
              <path d="M12 2v2m0 16v2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42M2 12h2m16 0h2M4.93 19.07l1.42-1.42m11.3-11.3 1.42-1.42" />
            </svg>
          ) : (
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M20.2 15.3A8.5 8.5 0 0 1 8.7 3.8 8.5 8.5 0 1 0 20.2 15.3Z" />
            </svg>
          )}
        </button>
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

        {sent && (
          <div className="sent-note" role="status">
            Code sent. Check your {tab === "phone" ? "messages" : "inbox"}.
          </div>
        )}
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
