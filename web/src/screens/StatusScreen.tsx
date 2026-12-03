import { useEffect, useState } from 'react';
import { listStatuses, myStatuses, type StatusUpdate } from '../api';
import { PlusIcon, StatusIcon } from '../icons';

export function StatusScreen() {
  const [mine, setMine] = useState<StatusUpdate[]>([]);
  const [recent, setRecent] = useState<StatusUpdate[]>([]);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const [m, r] = await Promise.all([myStatuses(), listStatuses()]);
        if (alive) {
          setMine(m);
          setRecent(r);
        }
      } catch {
        // leave empty state
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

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
          <div className="status-my-sub">
            {mine.length ? `${mine.length} active update${mine.length > 1 ? 's' : ''}` : 'Tap to add a status update'}
          </div>
        </div>
        <button type="button" className="status-add-btn" aria-label="Add status" disabled>
          <PlusIcon size={18} />
        </button>
      </div>

      <div className="status-section-title">Recent updates</div>
      <div className="status-rings-scroll">
        {recent.length === 0 ? (
          <div className="status-empty-inline">No recent status updates from your contacts.</div>
        ) : (
          recent.map((s) => (
            <div key={s.id} className="status-ring">
              <div className="status-ring-inner">
                <span className="status-ring-avatar">{(s.name ?? '?').charAt(0).toUpperCase()}</span>
              </div>
              <div className="status-ring-label">{s.name ?? s.username ?? 'Contact'}</div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}