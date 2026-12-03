import { useEffect, useState } from 'react';
import { media, type MediaBlob } from '../api';
import { FileIcon } from '../icons';
import { formatSize } from '../utils';

type State = { data: MediaBlob } | { error: true } | null;

export function MediaBubble({ mediaId }: { mediaId: string }) {
  const [state, setState] = useState<State>(null);

  useEffect(() => {
    let alive = true;
    setState(null);
    media(mediaId)
      .then((data) => {
        if (alive) setState({ data });
      })
      .catch(() => {
        if (alive) setState({ error: true });
      });
    return () => {
      alive = false;
    };
  }, [mediaId]);

  if (state && 'error' in state) {
    return <div className="media-error">Could not load this attachment</div>;
  }
  if (!state) return <div className="media-loading">Loading attachment…</div>;

  const { url, mime, name, size } = state.data;

  if (mime.startsWith('image/')) {
    return <img className="media-image" src={url} alt={name} loading="lazy" />;
  }
  if (mime.startsWith('video/')) {
    return <video className="media-video" src={url} controls preload="metadata" />;
  }
  if (mime.startsWith('audio/')) {
    return <audio className="media-audio" src={url} controls preload="metadata" />;
  }

  return (
    <a className="media-file" href={url} download={name}>
      <span className="media-file-icon">
        <FileIcon />
      </span>
      <span className="media-file-text">
        <span className="media-file-name">{name}</span>
        <span className="media-file-size">{formatSize(size)}</span>
      </span>
    </a>
  );
}
