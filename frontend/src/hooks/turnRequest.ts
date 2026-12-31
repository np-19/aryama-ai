import type { ChatTurnAttachment, TurnAttachment, TurnAttachmentInput } from './chatTurnTypes';

export function normalizeAttachments(input: ChatTurnAttachment | ChatTurnAttachment[]): TurnAttachment[] {
  return (Array.isArray(input) ? input : [input]).map((item) => {
    const source: TurnAttachmentInput = item instanceof File ? { file: item } : item;
    const { file, existingFileId, name, size, isImage, is_image, url } = source;
    return {
      file,
      existingFileId,
      name: name || file?.name || 'file',
      size: size ?? file?.size,
      isImage: isImage ?? is_image ?? Boolean(file?.type.startsWith('image/')),
      url: typeof url === 'string' ? url : null
    };
  });
}

// Keep the server and inspector field aliases at the display boundary.
export function attachmentMetadata({ name, size, isImage }: TurnAttachment) {
  return { filename: name, name, size, is_image: isImage, isImage };
}
