import { type ComponentType, createElement } from 'react';
import { X } from 'lucide-react';
import { IconButton } from './IconButton';

export interface DialogHeaderProps {
  title: string;
  icon: ComponentType<{ 'aria-hidden'?: boolean; className?: string }>;
  closeLabel: string;
  onClose: () => void;
}

export const DialogHeader = ({ title, icon, closeLabel, onClose }: DialogHeaderProps) => (
  <header className="workspace-dialog-header ui-dialog-header">
    {createElement(icon, { 'aria-hidden': true, className: 'workspace-dialog-icon' })}
    <h2>{title}</h2>
    <IconButton variant="outline" size="lg" label={closeLabel} onClick={onClose}><X /></IconButton>
  </header>
);
