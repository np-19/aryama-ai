import { Layers, ListChecks, MessageCircleMore, SquarePen, type LucideIcon } from 'lucide-react';

export interface SpaceSection {
  id: string;
  label: string;
  icon: LucideIcon;
}

export const SPACE_SECTIONS: SpaceSection[] = [
  { id: 'start', label: 'New chat', icon: SquarePen },
  { id: 'chats', label: 'Chats', icon: MessageCircleMore },
  { id: 'sources', label: 'Sources', icon: Layers },
  { id: 'progress', label: 'Progress', icon: ListChecks }
];
