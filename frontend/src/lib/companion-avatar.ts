import type { MessageKey } from "./i18n";

const imageTypes = ["image/png", "image/jpeg", "image/webp"];
const maxSourceBytes = 8 * 1024 * 1024;
const avatarSize = 128;
const pngHeader = [137, 80, 78, 71, 13, 10, 26, 10];
const riffHeader = [82, 73, 70, 70];
const webpHeader = [87, 69, 66, 80];

export const companionAvatarAccept = imageTypes.join(",");

/** A rejected avatar image; `key` is the copy to show. */
export class AvatarError extends Error {
  readonly key: MessageKey;
  constructor(key: MessageKey) {
    super(key);
    this.key = key;
    this.name = "AvatarError";
  }
}

/** Crop and re-encode a local image before sending it to app settings. */
export async function readCompanionAvatar(file: File): Promise<string> {
  if (file.size > maxSourceBytes) throw new AvatarError("Choose an image of 8 MB or less.");
  const bytes = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const matches = (header: number[], offset = 0) =>
    header.every((value, i) => bytes[i + offset] === value);
  const type = matches(pngHeader)
    ? "image/png"
    : matches([255, 216, 255])
      ? "image/jpeg"
      : matches(riffHeader) && matches(webpHeader, 8)
        ? "image/webp"
        : null;
  if (!type) throw new AvatarError("Choose a PNG, JPEG, or WebP image.");
  const source = URL.createObjectURL(file.slice(0, file.size, type));
  try {
    const image = new Image();
    image.src = source;
    await image.decode();
    const { naturalWidth: width, naturalHeight: height } = image;
    if (!width || !height || width * height > 40_000_000) throw new Error();
    const side = Math.min(width, height);
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = avatarSize;
    const context = canvas.getContext("2d");
    if (!context) throw new Error();
    context.drawImage(
      image,
      (width - side) / 2,
      (height - side) / 2,
      side,
      side,
      0,
      0,
      avatarSize,
      avatarSize,
    );
    return canvas.toDataURL("image/png");
  } catch {
    throw new AvatarError("Could not read this image.");
  } finally {
    URL.revokeObjectURL(source);
  }
}
