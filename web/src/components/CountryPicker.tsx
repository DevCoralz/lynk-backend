import { useEffect, useMemo, useRef, useState } from "react";
import { countries, type Country } from "../data/countries";

type Props = {
  value: Country;
  onChange: (c: Country) => void;
};

export default function CountryPicker({ value, onChange }: Props) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.body.style.overflow = "hidden";
    const t = window.setTimeout(() => searchRef.current?.focus(), 50);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = "";
      window.clearTimeout(t);
    };
  }, [open]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return countries;
    return countries.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.dialCode.replace(/\s/g, "").includes(q.replace(/\s/g, "")) ||
        c.code.toLowerCase().includes(q),
    );
  }, [query]);

  function select(c: Country) {
    onChange(c);
    setOpen(false);
    setQuery("");
  }

  return (
    <div className="country-picker">
      <button
        type="button"
        className="country"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        aria-expanded={open}
      >
        <span className="flag" aria-hidden>
          {value.flag}
        </span>
        <span className="country-code">{value.dialCode}</span>
        <span className="chevron" />
      </button>

      {open && (
        <div className="cp-backdrop" onClick={() => setOpen(false)}>
          <div
            className="cp-sheet"
            role="dialog"
            aria-modal="true"
            aria-label="Select country"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="cp-handle" aria-hidden />
            <div className="cp-header">
              <h3 className="cp-title">Select country</h3>
            </div>
            <div className="cp-search-wrap">
              <input
                ref={searchRef}
                className="cp-search"
                type="text"
                placeholder="Search country or code"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
            <ul className="cp-list">
              {filtered.map((c) => (
                <li key={c.code}>
                  <button
                    type="button"
                    className={`cp-option ${c.code === value.code ? "selected" : ""}`}
                    onClick={() => select(c)}
                  >
                    <span className="cp-flag" aria-hidden>
                      {c.flag}
                    </span>
                    <span className="cp-name">{c.name}</span>
                    <span className="cp-code">{c.dialCode}</span>
                  </button>
                </li>
              ))}
              {filtered.length === 0 && (
                <li className="cp-empty">No matches</li>
              )}
            </ul>
          </div>
        </div>
      )}
    </div>
  );
}
