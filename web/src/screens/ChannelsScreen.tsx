import { ChannelIcon, PlusIcon } from '../icons';

export function ChannelsScreen() {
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

      <div className="channel-section-title">Followed channels</div>
      <div className="empty-state">
        <h3>No channels yet</h3>
        <p>Channels you follow will appear here. Channel follow, posts and media need backend support.</p>
        <span className="coming-soon">Backend integration pending</span>
      </div>
    </div>
  );
}