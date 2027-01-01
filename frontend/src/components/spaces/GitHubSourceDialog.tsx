import { useRef, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { useCreateSpaceSource } from '../../hooks/useSpaces';
import { useConnections, useGitHubBranches, useGitHubRepos, useStartGitHubConnect } from '../../hooks/useConnections';
import type { GitHubRepoItem } from '../../types/api';
import { Check, Github } from 'lucide-react';
import { cn } from '../../lib/cn';
import { SettingsRow } from '../settings/SettingsRow';
import { Button } from '../ui/Button';
import { DialogHeader } from '../ui/DialogHeader';
import { Input, SearchField, Select } from '../ui/Field';
import { Modal } from '../ui/Modal';
import { SegmentedControl } from '../ui/SegmentedControl';
import { Tag } from '../ui/Tag';
import { ToggleSwitch } from '../ui/ToggleSwitch';

interface Props { spaceId: string; onClose: () => void }

export function GitHubSourceDialog({ spaceId, onClose }: Props) {
  const createSource = useCreateSpaceSource(spaceId);
  const closeModal = () => { if (!createSource.isPending) onClose(); };
  const ghPublicUrlRef = useRef<HTMLInputElement | null>(null);
  const [ghTab, setGhTab] = useState<'connected' | 'public'>('connected');
  const [ghFilter, setGhFilter] = useState('');
  const [selectedRepo, setSelectedRepo] = useState<GitHubRepoItem | null>(null);
  const [connectedBranch, setConnectedBranch] = useState('');
  const [publicBranch, setPublicBranch] = useState('');
  const ghBranch = ghTab === 'connected' ? connectedBranch : publicBranch;
  const setGhBranch = ghTab === 'connected' ? setConnectedBranch : setPublicBranch;
  const [ghPublicUrl, setGhPublicUrl] = useState('');
  const [ghPathPrefix, setGhPathPrefix] = useState('');
  const [ghIncludeIssues, setGhIncludeIssues] = useState(false);
  const [ghIncludePrs, setGhIncludePrs] = useState(false);

  const connectionsQuery = useConnections();
  const githubConn = connectionsQuery.data?.connections.find((c) => c.provider === 'github') ?? null;
  const appConfigured = Boolean(connectionsQuery.data?.github_app_configured);
  const startGhConnect = useStartGitHubConnect();
  const reposQuery = useGitHubRepos(ghTab === 'connected' && Boolean(githubConn));
  const branchesQuery = useGitHubBranches(
    ghTab === 'connected' ? selectedRepo?.owner ?? null : null,
    ghTab === 'connected' ? selectedRepo?.repo ?? null : null,
    ghTab === 'connected' ? selectedRepo?.installation_id ?? null : null,
  );
  const submitGitHub = (e: FormEvent) => {
    e.preventDefault();
    if (ghTab === 'connected' && !selectedRepo) return;
    const payload = ghTab === 'connected' && selectedRepo
      ? {
          kind: 'github_repo' as const,
          connection_id: reposQuery.data?.connection_id ?? githubConn?.id,
          owner: selectedRepo.owner,
          repo: selectedRepo.repo,
          branch: ghBranch.trim() || selectedRepo.default_branch,
          path_prefix: ghPathPrefix.trim(),
          installation_id: selectedRepo.installation_id,
          include_issues: ghIncludeIssues,
          include_prs: ghIncludePrs,
        }
      : {
          kind: 'github_repo' as const,
          url: ghPublicUrl.trim(),
          ...(ghBranch.trim() ? { branch: ghBranch.trim() } : {}),
          ...(ghPathPrefix.trim() ? { path_prefix: ghPathPrefix.trim() } : {}),
          include_issues: ghIncludeIssues,
          include_prs: ghIncludePrs,
        };

    createSource.mutate(payload, {
      onSuccess: () => {
        toast.success('GitHub repository queued for sync.');
        onClose();
      },
      onError: (err) => toast.error(err.message || 'Could not add GitHub repository.'),
    });
  };

  const handleConnectGitHub = async (mode: 'oauth' | 'install' = 'oauth') => {
    try {
      const res = await startGhConnect.mutateAsync({
        return_to: `/s/${spaceId}?tab=sources`,
        mode,
      });
      if (res?.url) window.location.assign(res.url);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not start GitHub connection.');
    }
  };

  const filteredRepos = (reposQuery.data?.repos ?? []).filter((r) =>
    r.full_name.toLowerCase().includes(ghFilter.trim().toLowerCase()),
  );

  return (
    <Modal
      open
      onClose={closeModal}
      ariaLabel="Add GitHub repository"
      className="workspace-form-dialog"
    >
      <DialogHeader
        title="Add GitHub repository"
        icon={Github}
        closeLabel="Close Add GitHub repository dialog"
        onClose={closeModal}
      />
      <form onSubmit={submitGitHub} className="workspace-form-dialog-form">
        <div className="workspace-form-dialog-body">
          <p className="workspace-form-intro">
            Search code and docs on demand. Optionally sync recent issues and pull requests.
          </p>
          <section className="settings-group" aria-labelledby="source-gh-repo-heading">
            <h4 id="source-gh-repo-heading">Repository</h4>
            <div className="settings-rows">
              <SettingsRow
                title="Source"
                description={
                  ghTab === 'connected'
                    ? 'Choose a repository from your connected GitHub account.'
                    : 'Connect a public repository by URL or owner/repo.'
                }
              >
                <SegmentedControl
                  ariaLabel="GitHub repository source mode"
                  className="workspace-dialog-seg"
                  value={ghTab}
                  onChange={(v) => setGhTab(v === 'public' ? 'public' : 'connected')}
                  options={[
                    { value: 'connected', label: 'Connected GitHub' },
                    { value: 'public', label: 'Public repo URL' },
                  ]}
                />
              </SettingsRow>
              <div className="workspace-field-row border-t border-line">
                {ghTab === 'connected' ? (
                  !githubConn ? (
                    <div className="rounded-bench border border-dashed border-line-strong bg-canvas px-4 py-5 text-center">
                      <p className="text-small text-muted">
                        {appConfigured
                          ? 'Connect your GitHub account to browse private and public repositories.'
                          : 'GitHub App OAuth is not configured on this server. Use the Public repo URL tab to connect a public repository.'}
                      </p>
                      {appConfigured ? (
                        <Button
                          type="button"
                          variant="primary"
                          className="mt-3"
                          disabled={startGhConnect.isPending}
                          onClick={() => handleConnectGitHub('oauth')}
                        >
                          <Github aria-hidden="true" />
                          {startGhConnect.isPending ? 'Redirecting…' : 'Connect GitHub'}
                        </Button>
                      ) : (
                        <Button
                          type="button"
                          variant="outline"
                          className="mt-3"
                          onClick={() => setGhTab('public')}
                        >
                          Use public repo URL
                        </Button>
                      )}
                    </div>
                  ) : (
                    <div className="space-y-2">
                      <SearchField
                        placeholder="Filter repositories…"
                        value={ghFilter}
                        onChange={(e) => setGhFilter(e.target.value)}
                      />
                      <div className="max-h-44 divide-y divide-line overflow-y-auto rounded-bench border border-line bg-panel">
                        {reposQuery.isLoading ? (
                          <p className="p-3 text-small text-muted">Loading repositories…</p>
                        ) : (reposQuery.data?.repos ?? []).length === 0 ? (
                          <div className="p-3 text-center">
                            <p className="text-small text-muted">No repositories granted yet.</p>
                            {appConfigured && (
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                className="mt-2"
                                disabled={startGhConnect.isPending}
                                onClick={() => handleConnectGitHub('install')}
                              >
                                Manage / Install GitHub App
                              </Button>
                            )}
                          </div>
                        ) : filteredRepos.length === 0 ? (
                          <p className="p-3 text-small text-muted">No repositories found.</p>
                        ) : (
                          filteredRepos.map((r) => {
                            const active = selectedRepo?.owner === r.owner && selectedRepo?.repo === r.repo;
                            return (
                              <button
                                key={r.full_name}
                                type="button"
                                onClick={() => {
                                  setSelectedRepo(r);
                                  setGhBranch(r.default_branch);
                                }}
                                className={cn(
                                  'flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-small transition-colors hover:bg-hover',
                                  active && 'bg-accent-tint font-medium text-accent',
                                )}
                              >
                                <span className="flex min-w-0 items-center gap-2">
                                  {active && <Check className="size-3.5 shrink-0" aria-hidden="true" />}
                                  <span className="truncate">{r.full_name}</span>
                                </span>
                                <Tag tone={active ? 'strong' : 'default'}>{r.private ? 'Private' : 'Public'}</Tag>
                              </button>
                            );
                          })
                        )}
                      </div>
                    </div>
                  )
                ) : (
                  <>
                    <label htmlFor="gh-public-url" className="workspace-field-label">
                      Repository URL or owner/repo
                    </label>
                    <Input
                      ref={ghPublicUrlRef}
                      id="gh-public-url"
                      size="lg"
                      required={ghTab === 'public'}
                      placeholder="https://github.com/owner/repo"
                      value={ghPublicUrl}
                      onChange={(e) => setGhPublicUrl(e.target.value)}
                    />
                  </>
                )}
              </div>
            </div>
          </section>

          {(ghTab === 'public' || selectedRepo) && (
            <section className="settings-group" aria-labelledby="source-gh-scope-heading">
              <h4 id="source-gh-scope-heading">Scope &amp; options</h4>
              <div className="settings-rows">
                <div className="workspace-field-row">
                  <div className="workspace-field-grid">
                    <div>
                      <label htmlFor="gh-branch" className="workspace-field-label">
                        Branch <span className="workspace-field-optional">(optional)</span>
                      </label>
                      {ghTab === 'connected' && branchesQuery.data?.branches?.length ? (
                        <Select
                          id="gh-branch"
                          value={ghBranch}
                          onChange={(val) => setGhBranch(String(val))}
                          options={branchesQuery.data.branches.map((b) => ({ value: b.name, label: b.name }))}
                        />
                      ) : (
                        <Input
                          id="gh-branch"
                          placeholder="main"
                          value={ghBranch}
                          onChange={(e) => setGhBranch(e.target.value)}
                        />
                      )}
                    </div>
                    <div>
                      <label htmlFor="gh-prefix" className="workspace-field-label">
                        Subfolder <span className="workspace-field-optional">(optional)</span>
                      </label>
                      <Input
                        id="gh-prefix"
                        placeholder="docs or backend/src"
                        value={ghPathPrefix}
                        onChange={(e) => setGhPathPrefix(e.target.value)}
                      />
                    </div>
                  </div>
                </div>
                <div className="divide-y divide-line border-t border-line px-4 py-1">
                  <ToggleSwitch
                    id="gh-include-issues"
                    checked={ghIncludeIssues}
                    onChange={setGhIncludeIssues}
                    label="Index recent Issues"
                    description="Include the 30 most recently updated issues in Space search."
                  />
                  <ToggleSwitch
                    id="gh-include-prs"
                    checked={ghIncludePrs}
                    onChange={setGhIncludePrs}
                    label="Index recent Pull Requests"
                    description="Include the 30 most recently updated pull requests."
                  />
                </div>
              </div>
            </section>
          )}
        </div>

        <footer className="workspace-dialog-footer justify-end!">
          <Button type="button" variant="ghost" onClick={closeModal} disabled={createSource.isPending}>
            Cancel
          </Button>
          <Button
            type="submit"
            variant="primary"
            disabled={
              createSource.isPending
              || (ghTab === 'connected' ? !selectedRepo : !ghPublicUrl.trim())
            }
          >
            {createSource.isPending ? 'Connecting…' : 'Add repository'}
          </Button>
        </footer>
      </form>
    </Modal>
  );
}
