import {
  BookOpen,
  BriefcaseBusiness,
  CalendarDays,
  Camera,
  ChartNoAxesCombined,
  CodeXml,
  FlaskConical,
  FolderClosed,
  Globe,
  GraduationCap,
  Heart,
  Lightbulb,
  Music2,
  Palette,
  Rocket,
  Wrench,
  type LucideIcon
} from 'lucide-react';

export const DEFAULT_SPACE_ICON = 'folder';

export interface SpaceIconOption {
  id: string;
  label: string;
  Icon: LucideIcon;
}

export const SPACE_ICONS: SpaceIconOption[] = [
  { id: 'folder', label: 'Folder', Icon: FolderClosed },
  { id: 'book', label: 'Book', Icon: BookOpen },
  { id: 'briefcase', label: 'Briefcase', Icon: BriefcaseBusiness },
  { id: 'graduation', label: 'Graduation cap', Icon: GraduationCap },
  { id: 'flask', label: 'Flask', Icon: FlaskConical },
  { id: 'palette', label: 'Palette', Icon: Palette },
  { id: 'code', label: 'Code', Icon: CodeXml },
  { id: 'idea', label: 'Lightbulb', Icon: Lightbulb },
  { id: 'chart', label: 'Chart', Icon: ChartNoAxesCombined },
  { id: 'calendar', label: 'Calendar', Icon: CalendarDays },
  { id: 'globe', label: 'Globe', Icon: Globe },
  { id: 'rocket', label: 'Rocket', Icon: Rocket },
  { id: 'heart', label: 'Heart', Icon: Heart },
  { id: 'music', label: 'Music', Icon: Music2 },
  { id: 'camera', label: 'Camera', Icon: Camera },
  { id: 'tools', label: 'Tools', Icon: Wrench }
];

const iconsById = new Map<string, SpaceIconOption>(SPACE_ICONS.map((option) => [option.id, option]));

export const getSpaceIcon = (id: string | null | undefined): SpaceIconOption =>
  (id ? iconsById.get(id) : undefined) ?? iconsById.get(DEFAULT_SPACE_ICON)!;
