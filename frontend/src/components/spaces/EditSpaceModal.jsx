import { useModels } from '../../hooks/useModels';
import { Select } from '../ui/Select';
import { useState } from 'react';
import { Bookmark, Check, FileText, SlidersHorizontal, Trash2, X } from 'lucide-react';
import { toast } from 'sonner';
import { useUpdateSpace } from '../../hooks/useSpaces';
import { Button } from '../ui/Button';
import { FieldLabel, Input, Textarea } from '../ui/Field';
import { SettingsRow } from '../settings/SettingsRow';
import { TabbedSettingsDialog } from '../settings/TabbedSettingsDialog';
import { SpaceMemoryPanel } from './SpaceMemoryPanel';
import { getSpaceIcon } from '../../lib/spaceIcons';
import { SpaceIconPicker } from './SpaceIconPicker';
import { ToggleSwitch } from '../ui/ToggleSwitch';

const TABS = [
  { id: 'general', label: 'General', icon: SlidersHorizontal, description: 'Manage this Space and how it uses files.' },
  { id: 'instructions', label: 'Instructions', icon: FileText, description: 'Set the instructions Aryama follows in this Space.' },
  { id: 'memory', label: 'Memory', icon: Bookmark, description: 'Manage the facts Aryama remembers in this Space.' }
];

export const EditSpaceModal = ({ open, space, onClose, onDelete, initialTab = 'general' }) => {
  const updateSpace = useUpdateSpace(space.id);
  const { data: models } = useModels();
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
  const [editIcon, setEditIcon] = useState(() => getSpaceIcon(space.icon).id);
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

  const saveEdit = (event) => {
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
      onError: (error) => toast.error(error?.message || 'Could not save the Space.'),
    });
  };

  return (
    <TabbedSettingsDialog
      open={open}
      title="Project settings"
      icon={getSpaceIcon(space.icon).Icon}
      onClose={onClose}
      tabs={TABS}
      activeTab={tab}
      onTabChange={setTab}
      idPrefix="project-settings"
    >
      {tab === 'memory' ? (
        <SpaceMemoryPanel space={space} />
      ) : (
        <form onSubmit={saveEdit} noValidate className="space-y-4">
          {tab === 'general' ? (
            <>
              <div>
                <FieldLabel htmlFor="space-edit-name">Name</FieldLabel>
                <Input
                  id="space-edit-name"
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  maxLength={120}
                  className="h-9 text-body font-semibold"
                />
              </div>
              <SpaceIconPicker value={editIcon} onChange={setEditIcon} />
              <div>
                <FieldLabel htmlFor="space-edit-desc">Description</FieldLabel>
                <Input
                  id="space-edit-desc"
                  value={editDesc}
                  onChange={(e) => setEditDesc(e.target.value)}
                  placeholder="One line about this Space"
                  maxLength={1000}
                />
              </div>
              <SettingsRow title="Default model" titleId="space-default-model"
                description="Use this model when you start or open a chat in this Space.">
                <Select aria-labelledby="space-default-model" value={editModel}
                  onChange={setEditModel} options={modelOptions} disabled={!models && !editModel} />
              </SettingsRow>
              <div className="settings-rows settings-padded divide-y divide-line">
                <ToggleSwitch
                  id={`edit-always-kb-${space.id}`}
                  checked={editAlwaysKb}
                  onChange={(val) => {
                    setEditAlwaysKb(val);
                    if (!val) setEditStrictKb(false);
                  }}
                  label="Search files first"
                  description="Look up matching passages in this Space's files before answering."
                />
                <ToggleSwitch
                  id={`edit-strict-kb-${space.id}`}
                  checked={editStrictKb}
                  onChange={(val) => {
                    setEditStrictKb(val);
                    if (val) setEditAlwaysKb(true);
                  }}
                  label="Use only these files"
                  description="No web search. Answers come only from this Space's files."
                />
              </div>
            </>
          ) : (
            <div>
              <FieldLabel htmlFor="space-edit-inst">Instructions</FieldLabel>
              <Textarea
                id="space-edit-inst"
                rows={7}
                value={editInst}
                onChange={(e) => setEditInst(e.target.value)}
                placeholder="Applied to every chat in this Space"
                maxLength={6000}
              />
            </div>
          )}
          <div className="flex justify-end gap-2 pt-1">
            <Button variant="ghost" size="sm" onClick={onClose}>
              <X className="size-3.5" />
              Cancel
            </Button>
            <Button type="submit" variant="primary" size="sm" disabled={!editName.trim() || updateSpace.isPending}>
              <Check className="size-3.5" />
              {updateSpace.isPending ? 'Saving…' : 'Save'}
            </Button>
          </div>
        </form>
      )}

      {tab === 'general' && (
        <section className="mt-6 border-t border-line pt-4">
          <SettingsRow title="Delete Space" description="Permanently remove this Space, its files, and its chats.">
            <Button variant="danger" onClick={onDelete} disabled={updateSpace.isPending}>
              <Trash2 /> Delete Space
            </Button>
          </SettingsRow>
        </section>
      )}
    </TabbedSettingsDialog>
  );
};
