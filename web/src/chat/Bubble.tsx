import { useState } from 'react';
import type { InlineButton, Message } from '../api';
import { CheckIcon, DoubleCheckIcon, TrashIcon } from '../icons';
import { formatTime } from '../utils';
import { MediaBubble } from './MediaBubble';

type Props = {
  message: Message;
  mine: boolean;
  read: boolean;
  last: boolean;
  onDelete?: () => void;
  onCallback?(message: Message, data: string): void;
};

export function Bubble({ message, mine, read, last, onDelete, onCallback }: Props) {
  const [tapped, setTapped] = useState<string[]>([]);
  const keyboard = message.deleted ? [] : (message.reply_markup?.inline_keyboard ?? []);

  function tap(button: InlineButton) {
    const data = button.callback_data;
    if (!data || tapped.includes(data) || !onCallback) return;
    setTapped((current) => [...current, data]);
    onCallback(message, data);
  }

  return (
    <div className={`msg-row ${mine ? 'out' : 'in'}`}>
      <div className={`bubble${last ? ' last' : ''}`}>
        {message.deleted ? (
          <span className="deleted">This message was deleted</span>
        ) : (
          <>
            {message.media_id ? <MediaBubble mediaId={message.media_id} /> : null}
            {message.text ? <span className="bubble-text">{message.text}</span> : null}
            {keyboard.length > 0 ? (
              <div className="keyboard">
                {keyboard.map((row, rowIndex) => (
                  <div
                    className="keyboard-row"
                    key={`row-${rowIndex}`}
                    style={{ gridTemplateColumns: `repeat(${row.length}, minmax(0, 1fr))` }}
                  >
                    {row.map((button, buttonIndex) =>
                      button.url ? (
                        <a
                          className="keyboard-btn"
                          key={`url-${rowIndex}-${buttonIndex}`}
                          href={button.url}
                          target="_blank"
                          rel="noreferrer"
                        >
                          {button.text}
                        </a>
                      ) : (
                        <button
                          type="button"
                          className="keyboard-btn"
                          key={`cb-${rowIndex}-${buttonIndex}`}
                          disabled={button.callback_data ? tapped.includes(button.callback_data) : true}
                          onClick={() => tap(button)}
                        >
                          {button.text}
                        </button>
                      ),
                    )}
                  </div>
                ))}
              </div>
            ) : null}
          </>
        )}
        <span className="meta">
          <span className="time">{formatTime(message.created_at)}</span>
          {mine && !message.deleted ? (
            read ? (
              <span className="checks read">
                <DoubleCheckIcon />
              </span>
            ) : (
              <span className="checks">
                <CheckIcon />
              </span>
            )
          ) : null}
        </span>
        {mine && !message.deleted && onDelete ? (
          <button
            type="button"
            className="bubble-delete"
            title="Delete message"
            aria-label="Delete message"
            onClick={onDelete}
          >
            <TrashIcon />
          </button>
        ) : null}
      </div>
    </div>
  );
}
