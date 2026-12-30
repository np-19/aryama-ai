import {
  CircleAlert,
  CircleCheck,
  Cloud,
  Database,
  Download,
  HardDrive,
  Info,
  ListOrdered,
  RotateCcw,
  Server,
  type LucideIcon
} from 'lucide-react';

const generatedIcons: Readonly<Record<string, LucideIcon>> = {
  database: Database,
  server: Server,
  storage: HardDrive,
  cloud: Cloud,
  queue: ListOrdered,
  warning: CircleAlert,
  info: Info,
  check: CircleCheck,
  download: Download,
  reset: RotateCcw
};

export function GeneratedIcon({ name }: { name?: string }) {
  if (typeof name !== 'string' || !Object.hasOwn(generatedIcons, name)) return null;
  const Icon = generatedIcons[name];
  return <Icon className="size-4 shrink-0" aria-hidden="true" focusable="false" />;
}
