import { PlusIcon, StatusIcon } from '../icons';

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

      <div className="status-my-row">
        <div className="status-ring status-ring-own">
          <div className="status-ring-inner">
            <span className="status-ring-avatar">+</span>
          </div>
        </div>
        <div className="status-my-body">
          <div className="status-my-title">My status</div>
          <div className="status-my-sub">Tap to add a status update</div>
        </div>
        <button type="button" className="status-add-btn" aria-label="Add status" disabled>
          <PlusIcon size={18} />
        </button>
      </div>

      <div className="status-section-title">Recent updates</div>
      <div className="status-rings-scroll">
        <div className="status-empty-inline">
          No recent status updates from your contacts.
        </div>
      </div>

      <div className="empty-state">
        <h3>Status updates</h3>
        <p>Create a text, photo or video status. Status viewing and replies need backend support.</p>
        <span className="coming-soon">Backend integration pending</span>
      </div>
    </div>
  );
}