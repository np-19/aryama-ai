import { useRef, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { useCreateSpaceSource } from '../../hooks/useSpaces';
import { Globe } from 'lucide-react';
import { SettingsRow } from '../settings/SettingsRow';
import { Button } from '../ui/Button';
import { DialogHeader } from '../ui/DialogHeader';
import { Input } from '../ui/Field';
import { Modal } from '../ui/Modal';
import { SegmentedControl } from '../ui/SegmentedControl';

interface Props { spaceId: string; onClose: () => void }

export function UrlSourceDialog({ spaceId, onClose }: Props) {
  const createSource = useCreateSpaceSource(spaceId);
  const closeModal = () => { if (!createSource.isPending) onClose(); };
  const urlInputRef = useRef<HTMLInputElement | null>(null);
  const [urlValue, setUrlValue] = useState('');
  const [urlTitle, setUrlTitle] = useState('');
  const [urlCrawlMode, setUrlCrawlMode] = useState<'page' | 'docs_prefix'>('page');

  const submitUrl = (e: FormEvent) => {
    e.preventDefault();
    createSource.mutate(
      {
        kind: 'url',
        url: urlValue.trim(),
        ...(urlTitle.trim() ? { title: urlTitle.trim() } : {}),
        crawl_mode: urlCrawlMode,
      },
      {
        onSuccess: () => {
          toast.success('URL source queued for indexing.');
          onClose();
        },
        onError: (err) => toast.error(err.message || 'Could not add URL source.'),
      },
    );
  };

  return (
    <Modal
      open
      onClose={closeModal}
      initialFocusRef={urlInputRef}
      ariaLabel="Add web URL"
      className="workspace-form-dialog"
    >
      <DialogHeader
        title="Add web URL"
        icon={Globe}
        closeLabel="Close Add web URL dialog"
        onClose={closeModal}
      />
      <form onSubmit={submitUrl} className="workspace-form-dialog-form">
        <div className="workspace-form-dialog-body">
          <p className="workspace-form-intro">
            Fetch a web page or documentation prefix so chats in this Space can search and cite it.
          </p>
          <section className="settings-group" aria-labelledby="source-url-dest-heading">
            <h4 id="source-url-dest-heading">Destination</h4>
            <div className="settings-rows">
              <div className="workspace-field-row">
                <div className="workspace-field-grid">
                  <div>
                    <label htmlFor="source-url-input" className="workspace-field-label">Page or docs URL</label>
                    <Input
                      ref={urlInputRef}
                      id="source-url-input"
                      type="url"
                      required
                      placeholder="https://docs.example.com/guide"
                      value={urlValue}
                      onChange={(e) => setUrlValue(e.target.value)}
                    />
                  </div>
                  <div>
                    <label htmlFor="source-url-title" className="workspace-field-label">
                      Label <span className="workspace-field-optional">(optional)</span>
                    </label>
                    <Input
                      id="source-url-title"
                      placeholder="API Guide"
                      value={urlTitle}
                      onChange={(e) => setUrlTitle(e.target.value)}
                    />
                  </div>
                </div>
              </div>
            </div>
          </section>
          <section className="settings-group" aria-labelledby="source-url-index-heading">
            <h4 id="source-url-index-heading">Indexing</h4>
            <div className="settings-rows">
              <SettingsRow
                title="Crawl scope"
                titleId="source-url-scope-label"
                description={
                  urlCrawlMode === 'page'
                    ? 'Indexes only this exact page.'
                    : 'Crawls linked pages under this URL path, up to 15 pages.'
                }
              >
                <SegmentedControl
                  ariaLabelledBy="source-url-scope-label"
                  className="workspace-dialog-seg"
                  value={urlCrawlMode}
                  onChange={(v) => setUrlCrawlMode(v === 'docs_prefix' ? 'docs_prefix' : 'page')}
                  options={[
                    { value: 'page', label: 'Single page' },
                    { value: 'docs_prefix', label: 'Docs prefix' },
                  ]}
                />
              </SettingsRow>
            </div>
          </section>
        </div>
        <footer className="workspace-dialog-footer justify-end!">
          <Button type="button" variant="ghost" onClick={closeModal} disabled={createSource.isPending}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={createSource.isPending || !urlValue.trim()}>
            {createSource.isPending ? 'Adding…' : 'Add URL'}
          </Button>
        </footer>
      </form>
    </Modal>
  );
}
