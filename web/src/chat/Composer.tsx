import { useRef, useState } from 'react';
import { uploadMedia } from '../api';
import { AttachIcon, MicIcon, SendIcon } from '../icons';
import { errorMessage } from '../utils';

type Props = {
  disabled: boolean;
  onSend(text: string, mediaId?: string): void;
  onTyping(): void;
  onError(message: string): void;
};

export function Composer({ disabled, onSend, onTyping, onError }: Props) {
  const [text, setText] = useState('');
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const areaRef = useRef<HTMLTextAreaElement>(null);

  function resize() {
    const element = areaRef.current;
    if (!element) return;
    element.style.height = 'auto';
    element.style.height = `${Math.min(element.scrollHeight, 144)}px`;
  }

  function submit() {
    const value = text.trim();
    if (!value || disabled || uploading) return;
    onSend(value);
    setText('');
    requestAnimationFrame(() => {
      resize();
      areaRef.current?.focus();
    });
  }

  async function attach(file: File) {
    setUploading(true);
    try {
      const uploaded = await uploadMedia(file);
      onSend(text.trim(), uploaded.media_id);
      setText('');
    } catch (failure) {
      onError(errorMessage(failure));
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  }

  return (
    <div className="composer">
      <div className="composer-box">
        <input
          ref={fileRef}
          type="file"
          hidden
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void attach(file);
          }}
        />
        <button
          type="button"
          className="icon-btn attach"
          onClick={() => fileRef.current?.click()}
          disabled={disabled || uploading}
          title="Attach a file"
          aria-label="Attach a file"
        >
          {uploading ? <span className="spinner dark" /> : <AttachIcon />}
        </button>
        <textarea
          ref={areaRef}
          value={text}
          rows={1}
          placeholder={disabled ? 'Select a chat' : uploading ? 'Uploading…' : 'Message'}
          disabled={disabled || uploading}
          onChange={(event) => {
            setText(event.target.value);
            onTyping();
            resize();
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              submit();
            }
          }}
        />
        <button
          type="button"
          className="send-btn"
          onClick={submit}
          disabled={disabled || uploading}
          title={text.trim().length === 0 ? 'Voice message' : 'Send'}
          aria-label={text.trim().length === 0 ? 'Voice message' : 'Send message'}
        >
          {text.trim().length === 0 ? <MicIcon /> : <SendIcon />}
        </button>
      </div>
    </div>
  );
}
