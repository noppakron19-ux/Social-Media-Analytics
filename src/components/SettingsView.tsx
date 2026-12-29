import ManualSyncPanel from './ManualSyncPanel';

/**
 * Settings is intentionally limited to active PostgreSQL-backed controls.
 * Legacy settings sections were removed in Phase 5.10.
 */
export default function SettingsView() {
  return (
    <div className="space-y-6">
      <ManualSyncPanel />
    </div>
  );
}
