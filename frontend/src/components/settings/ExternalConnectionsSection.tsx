import { useState } from 'react';
import { ExternalLink, Github, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import {
  useConnections,
  useDisconnectConnection,
  useStartGitHubConnect,
} from '../../hooks/useConnections';
import { formatRelative } from '../../lib/format';
import { Button } from '../ui/Button';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { Tag } from '../ui/Tag';
import type { ExternalConnection } from '../../types/api';

export const ExternalConnectionsSection = () => {
  const { data, isLoading } = useConnections();
  const startConnect = useStartGitHubConnect();
  const disconnect = useDisconnectConnection();
  const [confirmTarget, setConfirmTarget] = useState<ExternalConnection | null>(null);
  const [purgePrivate, setPurgePrivate] = useState(false);

  const connections = data?.connections ?? [];
  const githubConn = connections.find((c) => c.provider === 'github') ?? null;
  const appConfigured = Boolean(data?.github_app_configured);

  const handleConnect = async (mode: 'oauth' | 'install' = 'oauth') => {
    try {
      const returnTo = `${window.location.pathname}${window.location.search}`;
      const res = await startConnect.mutateAsync({ return_to: returnTo, mode });
      if (res?.url) {
        window.location.assign(res.url);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not start GitHub connection.');
    }
  };

  const handleDisconnect = () => {
    if (!confirmTarget) return;
    disconnect.mutate(
      { id: confirmTarget.id, purge: purgePrivate },
      {
        onSuccess: () => {
          toast.success('Disconnected GitHub.');
          setConfirmTarget(null);
          setPurgePrivate(false);
        },
        onError: (err) => {
          toast.error(err instanceof Error ? err.message : 'Could not disconnect GitHub.');
        },
      },
    );
  };

  return (
    <section className="settings-group" aria-labelledby="settings-connected-apps-heading">
      <div className="settings-section-heading">
        <h4 id="settings-connected-apps-heading">Connected apps</h4>
      </div>
      <div className="settings-rows integration-surface">
        <div className="integration-connection-row">
          <div className="integration-provider">
            <span className="settings-avatar font-mono text-caption" aria-hidden="true">
              <Github className="size-4" />
            </span>
            <div>
              <div className="integration-provider-title">
                <h5>GitHub</h5>
                {githubConn && <Tag tone="strong">Connected</Tag>}
              </div>
              <p className="integration-provider-meta">
                {githubConn ? (
                  <>
                    <span className="font-mono">@{githubConn.account_login}</span>
                    {githubConn.updated_at && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>Updated {formatRelative(githubConn.updated_at)}</span>
                      </>
                    )}
                  </>
                ) : appConfigured ? (
                  <span>Connect your GitHub App to search private repositories and sync on push.</span>
                ) : (
                  <span>GitHub App is not configured on this server. Public repo URLs still work in Spaces.</span>
                )}
              </p>
            </div>
          </div>

          <div className="integration-row-actions">
            {githubConn ? (
              <>
                {appConfigured && (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={startConnect.isPending}
                    onClick={() => handleConnect('install')}
                  >
                    Manage repos
                    <ExternalLink className="size-3.5" aria-hidden="true" />
                  </Button>
                )}
                <Button
                  variant="danger"
                  size="sm"
                  disabled={disconnect.isPending}
                  onClick={() => setConfirmTarget(githubConn)}
                >
                  <Trash2 className="size-3.5" aria-hidden="true" />
                  Disconnect
                </Button>
              </>
            ) : (
              <Button
                variant="primary"
                size="sm"
                disabled={isLoading || !appConfigured || startConnect.isPending}
                onClick={() => handleConnect('oauth')}
              >
                {startConnect.isPending ? 'Redirecting…' : 'Connect GitHub'}
              </Button>
            )}
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={Boolean(confirmTarget)}
        onClose={() => {
          if (!disconnect.isPending) {
            setConfirmTarget(null);
            setPurgePrivate(false);
          }
        }}
        onConfirm={handleDisconnect}
        busy={disconnect.isPending}
        title="Disconnect GitHub?"
        description="Private repositories attached to your Spaces will stop syncing until you reconnect."
        confirmLabel="Disconnect"
      />
    </section>
  );
};
