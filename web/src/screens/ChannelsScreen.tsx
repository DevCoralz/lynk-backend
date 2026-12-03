import { useEffect, useState } from 'react';
import { listChannels, type Channel } from '../api';
import { ChannelIcon, PlusIcon } from '../icons';

export function ChannelsScreen() {
  const [channels, setChannels] = useState<Channel[]>([]);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const list = await listChannels();
        if (alive) setChannels(list);
      } catch {
        // leave empty
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  return (
    <div className="screen">
      <div className="screen-header">
        <ChannelIcon size={24} />
        <div>
          <div className="screen-title">Channels</div>
          <div className="screen-sub">Follow public channels</div>
        </div>
      </div>

      <div className="channel-actions">
        <button type="button" className="channel-action-btn" disabled>
          <PlusIcon size={18} />
          <span>Create channel</span>
        </button>
        <button type="button" className="channel-action-btn secondary" disabled>
          <span>Discover</span>
        </button>
      </div>

      <div className="channel-section-title">Channels</div>
      {channels.length === 0 ? (
        <div className="empty-state">
          <h3>No channels yet</h3>
          <p>Channels you follow will appear here.</p>
        </div>
      ) : (
        <div className="settings-list">
          {channels.map((c) => (
            <div key={c.id} className="settings-row">
              <span className="settings-body">
                <div className="settings-title">{c.name}</div>
                <div className="settings-sub">
                  {c.is_public ? 'Public' : 'Private'} · {c.follower_count ?? 0} followers
                </div>
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}