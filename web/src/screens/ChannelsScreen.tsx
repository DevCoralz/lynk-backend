import { ChannelIcon } from '../icons';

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
      <div className="empty-state">
        <h3>No channels yet</h3>
        <p>Discover and follow channels here once available.</p>
        <span className="coming-soon">Coming soon</span>
      </div>
    </div>
  );
}