import { StatusIcon } from '../icons';

export function StatusScreen() {
  return (
    <div className="screen">
      <div className="screen-header">
        <StatusIcon size={24} />
        <div>
          <div className="screen-title">Status</div>
          <div className="screen-sub">Share updates with your contacts</div>
        </div>
      </div>
      <div className="empty-state">
        <h3>No status updates yet</h3>
        <p>Status updates will appear here once the backend is connected.</p>
        <span className="coming-soon">Coming soon</span>
      </div>
    </div>
  );
}