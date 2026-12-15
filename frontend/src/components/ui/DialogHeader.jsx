import { createElement } from 'react';
import { X } from 'lucide-react';
import { IconButton } from './IconButton';

export const DialogHeader = ({ title, icon, closeLabel, onClose }) => (
  <header className="workspace-dialog-header">
    {createElement(icon, { 'aria-hidden': true, className: 'workspace-dialog-icon' })}
    <h2>{title}</h2>
    <IconButton size="lg" label={closeLabel} onClick={onClose}><X /></IconButton>
  </header>
);
