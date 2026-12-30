const iconifyId = /^(logos|devicon):([a-z0-9]+(?:-[a-z0-9]+)*)$/;

export function getDiagramIconifyUrl(id: string | null | undefined): string | undefined {
  if (!id || id.length > 100) return;
  const match = iconifyId.exec(id);
  if (!match || match[0] !== id) return;
  const [, collection, name] = match;
  return `https://api.iconify.design/${collection}/${name}.svg`;
}
