import { useEffect, useState, type FormEvent } from 'react';
import {
  clearBotUpdates,
  createBot,
  deleteBot,
  listBots,
  rotateBotToken,
  type Bot,
} from '../api';
import { Avatar } from '../Avatar';
import { CloseIcon } from '../icons';
import { errorMessage } from '../utils';

type Props = {
  onClose(): void;
  onCreated(): void;
};

export function BotStudio({ onClose, onCreated }: Props) {
  const [bots, setBots] = useState<Bot[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [username, setUsername] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);

  async function load() {
    try {
      setBots(await listBots());
    } catch (failure) {
      setError(errorMessage(failure));
    }
  }

  useEffect(() => {
    void load();
  }, []);

  function showToken(value: string) {
    setToken(value);
    setCopied(false);
  }

  async function create(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const result = await createBot({
        username: username.trim().toLowerCase(),
        name: name.trim(),
        description: description.trim() || null,
      });
      showToken(result.token);
      setUsername('');
      setName('');
      setDescription('');
      await load();
      onCreated();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  async function rotate(bot: Bot) {
    try {
      showToken(await rotateBotToken(bot.id));
    } catch (failure) {
      setError(errorMessage(failure));
    }
  }

  async function remove(bot: Bot) {
    if (!window.confirm(`Delete @${bot.username}? Its messages are deleted too.`)) return;
    try {
      await deleteBot(bot.id);
      setBots((current) => current?.filter((item) => item.id !== bot.id) ?? null);
      onCreated();
    } catch (failure) {
      setError(errorMessage(failure));
    }
  }

  async function clear(bot: Bot) {
    try {
      await clearBotUpdates(bot.id);
      await load();
    } catch (failure) {
      setError(errorMessage(failure));
    }
  }

  async function copy() {
    if (!token) return;
    try {
      await navigator.clipboard.writeText(token);
      setCopied(true);
    } catch {
      setError('Copy failed. Select the token and copy it by hand.');
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(event) => event.stopPropagation()}>
        <header className="modal-head">
          <div>
            <h2 className="modal-title">Bot studio</h2>
            <p className="modal-sub">
              Bots answer through the Bot API. Create one, then poll <code>getUpdates</code> or
              set a webhook.
            </p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            <CloseIcon size={20} />
          </button>
        </header>

        {token ? (
          <div className="token-box">
            <div className="token-label">Copy this token now — it is shown once</div>
            <code className="token-value">{token}</code>
            <button type="button" className="button small" onClick={() => void copy()}>
              {copied ? 'Copied' : 'Copy token'}
            </button>
            <button type="button" className="link small-link" onClick={() => setToken(null)}>
              Done
            </button>
          </div>
        ) : null}

        <form className="bot-form" onSubmit={create}>
          <div className="bot-form-row">
            <label className="field">
              <span className="field-label">Username</span>
              <input
                value={username}
                onChange={(event) => setUsername(event.target.value)}
                placeholder="helper_bot"
                autoCapitalize="none"
                spellCheck={false}
                minLength={3}
                maxLength={30}
                required
              />
            </label>
            <label className="field">
              <span className="field-label">Name</span>
              <input
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="Helper Bot"
                minLength={2}
                maxLength={64}
                required
              />
            </label>
          </div>
          <label className="field">
            <span className="field-label">Description <span className="field-optional">optional</span></span>
            <input
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              placeholder="What the bot does"
              maxLength={512}
            />
          </label>
          <p className="field-hint">Handles use a-z, 0-9 and _ and end with "bot".</p>
          <button type="submit" className="button primary" disabled={busy}>
            {busy ? <span className="spinner" /> : 'Create bot'}
          </button>
        </form>

        {error ? <p className="form-error">{error}</p> : null}

        <div className="bot-list">
          {bots === null ? <div className="list-note">Loading bots…</div> : null}
          {bots?.length === 0 ? (
            <div className="list-note">No bots yet. Create one above.</div>
          ) : null}
          {bots?.map((bot) => (
            <div className="bot-row" key={bot.id}>
              <Avatar name={bot.name} size={40} />
              <div className="bot-body">
                <div className="bot-name">
                  {bot.name} <span className="bot-tag">bot</span>
                </div>
                <div className="bot-handle">@{bot.username}</div>
                <div className="bot-meta">
                  {bot.webhookUrl ? 'webhook set' : 'no webhook'} · {bot.pendingUpdates} pending
                  {bot.lastError ? ` · ${bot.lastError}` : ''}
                </div>
              </div>
              <div className="bot-actions">
                <button type="button" className="link small-link" onClick={() => void rotate(bot)}>
                  New token
                </button>
                <button type="button" className="link small-link" onClick={() => void clear(bot)}>
                  Clear updates
                </button>
                <button
                  type="button"
                  className="link small-link danger"
                  onClick={() => void remove(bot)}
                >
                  Delete
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
