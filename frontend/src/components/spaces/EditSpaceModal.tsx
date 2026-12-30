import { useState, type FormEvent } from 'react';
import { Bookmark, FileText, SlidersHorizontal, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { useModels } from '../../hooks/useModels';
import { useUpdateSpace } from '../../hooks/useSpaces';
import { getSpaceIcon } from '../../lib/spaceIcons';
import { SettingsRow } from '../settings/SettingsRow';
import { TabbedSettingsDialog, type SettingsTabItem } from '../settings/TabbedSettingsDialog';
import { Button } from '../ui/Button';
import { Input } from '../ui/Field';
import { Select } from '../ui/Select';
import { ToggleSwitch } from '../ui/ToggleSwitch';
import { SpaceIconPicker } from './SpaceIconPicker';
import { SpaceInstructionsField } from './SpaceInstructionsField';
import { SpaceMemoryPanel } from './SpaceMemoryPanel';
import type { ModelSpec, Space } from '../../types/api';

const TABS: SettingsTabItem[] = [
  { id: 'general', label: 'General', icon: SlidersHorizontal, description: 'Manage this Space and how it uses files.' },
  { id: 'instructions', label: 'Instructions', icon: FileText, description: 'Set the instructions Aryama follows in this Space.' },
  { id: 'memory', label: 'Memory', icon: Bookmark, description: 'Manage the facts Aryama remembers in this Space.' }
];

export interface EditSpaceModalProps {
  open: boolean;
  space: Space;
  onClose: () => void;
  onDelete: () => void;
  initialTab?: string;
}

export const EditSpaceModal = ({ open, space, onClose, onDelete, initialTab = 'general' }: EditSpaceModalProps) => {
  const updateSpace = useUpdateSpace(space.id);
  const { data: models } = useModels() as { data: ModelSpec[] | undefined };
  const [editModel, setEditModel] = useState(space.default_model_id ?? '');
  const modelOptions = [
    { value: '', label: 'Use account model' },
    ...(models ?? []).map((model) => ({ value: model.id, label: model.name })),
  ];
  if (editModel && !modelOptions.some((option) => option.value === editModel)) {
    modelOptions.push({ value: editModel, label: models ? 'Unavailable model' : 'Current Space model' });
  }
  const [tab, setTab] = useState(initialTab);
  const [editName, setEditName] = useState(space.name);
  const [editIcon, setEditIcon] = useState<string>(() => getSpaceIcon(space.icon).id);
  const [editDesc, setEditDesc] = useState(space.description || '');
  const [editInst, setEditInst] = useState(space.system_instruction || '');
  const [editAlwaysKb, setEditAlwaysKb] = useState(space.always_search_kb ?? true);
  const [editStrictKb, setEditStrictKb] = useState(space.strict_kb_only ?? false);

  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setTab(initialTab);
      setEditName(space.name);
      setEditModel(space.default_model_id ?? '');
      setEditIcon(getSpaceIcon(space.icon).id);
      setEditDesc(space.description || '');
      setEditInst(space.system_instruction || '');
      setEditAlwaysKb(space.always_search_kb ?? true);
      setEditStrictKb(space.strict_kb_only ?? false);
    }
  }

  const saveEdit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!editName.trim() || updateSpace.isPending) return;
    updateSpace.mutate({
      name: editName.trim(),
      ...(editModel !== (space.default_model_id ?? '') && { default_model_id: editModel || null }),
      ...(editIcon !== getSpaceIcon(space.icon).id && { icon: editIcon }),
      description: editDesc.trim(),
      system_instruction: editInst.trim(),
      always_search_kb: editAlwaysKb || editStrictKb,
      strict_kb_only: editStrictKb,
    }, {
      onSuccess: () => {
        toast.success('Space saved.');
        onClose();
      },
      onError: (error: unknown) => {
        const message = error instanceof Error ? error.message : '';
        toast.error(message || 'Could not save the Space.');
      },
    });
  };

  return (
    <TabbedSettingsDialog
      open={open}
      title="Project settings"
      icon={getSpaceIcon(editIcon).Icon}
      onClose={onClose}
      tabs={TABS}
      activeTab={tab}
      onTabChange={setTab}
      idPrefix="project-settings"
    >
      {tab === 'memory' ? (
        <SpaceMemoryPanel space={space} />
      ) : (
        <form onSubmit={saveEdit} noValidate className="space-y-6">
          {tab === 'general' ? (
            <>
              <section className="settings-group" aria-labelledby="space-details-heading">
                <h4 id="space-details-heading">Details</h4>
                <div className="settings-rows">
                  <div className="workspace-field-row">
                    <label htmlFor="space-edit-name" className="workspace-field-label">Name</label>
                    <Input
                      id="space-edit-name"
                      size="lg"
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      maxLength={120}
                      className="font-semibold"
                    />
                  </div>
                  <div className="workspace-field-row">
                    <label htmlFor="space-edit-desc" className="workspace-field-label">Description</label>
                    <Input
                      id="space-edit-desc"
                      value={editDesc}
                      onChange={(e) => setEditDesc(e.target.value)}
                      placeholder="One line about this Space"
                      maxLength={1000}
                    />
                  </div>
                  <div className="workspace-field-row">
                    <SpaceIconPicker value={editIcon} onChange={setEditIcon} />
                  </div>
                </div>
              </section>

              <section className="settings-group" aria-labelledby="space-model-files-heading">
                <h4 id="space-model-files-heading">Model &amp; files</h4>
                <div className="settings-rows">
                  <SettingsRow
                    className="settings-default-model"
                    title="Default model"
                    titleId="space-default-model"
                    description="Use this model when you start or open a chat in this Space."
                  >
                    <Select
                      aria-labelledby="space-default-model"
                      size="lg"
                      value={editModel}
                      onChange={(val) => setEditModel(String(val))}
                      options={modelOptions}
                      disabled={!models && !editModel}
                    />
                  </SettingsRow>
                  <div className="divide-y divide-line border-t border-line px-4 py-1">
                    <ToggleSwitch
                      id={`edit-always-kb-${space.id}`}
                      checked={editAlwaysKb}
                      onChange={(val: boolean) => {
                        setEditAlwaysKb(val);
                        if (!val) setEditStrictKb(false);
                      }}
                      label="Search files first"
                      description="Look up matching passages in this Space's files before answering."
                    />
                    <ToggleSwitch
                      id={`edit-strict-kb-${space.id}`}
                      checked={editStrictKb}
                      onChange={(val: boolean) => {
                        setEditStrictKb(val);
                        if (val) setEditAlwaysKb(true);
                      }}
                      label="Use only these files"
                      description="No web search. Answers come only from this Space's files."
                    />
                  </div>
                </div>
              </section>
            </>
          ) : (
            <section className="settings-group">
              <div className="settings-rows">
                <SpaceInstructionsField id="space-edit-inst" rows={8} value={editInst} onChange={setEditInst} />
              </div>
            </section>
          )}
          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" variant="ghost" onClick={onClose} disabled={updateSpace.isPending}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={!editName.trim() || updateSpace.isPending}>
              {updateSpace.isPending ? 'Saving…' : 'Save'}
            </Button>
          </div>
        </form>
      )}

      {tab === 'general' && (
        <section className="settings-group mt-6 border-t border-line pt-4" aria-labelledby="space-danger-heading">
          <h4 id="space-danger-heading">Danger zone</h4>
          <div className="settings-rows">
            <SettingsRow title="Delete Space" description="Permanently remove this Space, its files, and its chats.">
              <Button variant="danger" onClick={onDelete} disabled={updateSpace.isPending}>
                <Trash2 aria-hidden="true" /> Delete Space
              </Button>
            </SettingsRow>
          </div>
        </section>
      )}
    </TabbedSettingsDialog>
  );
};
