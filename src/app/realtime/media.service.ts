import { randomUUID } from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { env } from "../config";
import { SchemaValidationError } from "../@types/errors/schema-validation-error";
import { PayloadTooLargeError } from "../@types/errors/payload-too-large-error";
import { NotFoundError } from "../@types/errors/not-found-error";

export const AUDIO_MAX_BYTES = 10 * 1024 * 1024;
export const DEFAULT_IMAGE_MAX_BYTES = 10 * 1024 * 1024;
export const DEFAULT_VIDEO_MAX_BYTES = 50 * 1024 * 1024;

type MediaFormat = { ext: string; contentType: string };
type AudioFormat = MediaFormat;

const AUDIO_FORMATS: Record<string, AudioFormat> = {
  "audio/webm": { ext: "webm", contentType: "audio/webm" },
  "audio/ogg": { ext: "ogg", contentType: "audio/ogg" },
  "audio/mp4": { ext: "m4a", contentType: "audio/mp4" },
  "audio/x-m4a": { ext: "m4a", contentType: "audio/mp4" },
  "audio/mpeg": { ext: "mp3", contentType: "audio/mpeg" },
  "audio/mp3": { ext: "mp3", contentType: "audio/mpeg" },
  "audio/wav": { ext: "wav", contentType: "audio/wav" },
  "audio/x-wav": { ext: "wav", contentType: "audio/wav" },
  "audio/wave": { ext: "wav", contentType: "audio/wav" },
};

const CONTENT_TYPE_BY_EXT: Record<string, string> = {
  webm: "audio/webm",
  ogg: "audio/ogg",
  m4a: "audio/mp4",
  mp3: "audio/mpeg",
  wav: "audio/wav",
};

const IMAGE_FORMATS: Record<string, MediaFormat> = {
  "image/jpeg": { ext: "jpg", contentType: "image/jpeg" },
  "image/jpg": { ext: "jpg", contentType: "image/jpeg" },
  "image/png": { ext: "png", contentType: "image/png" },
  "image/gif": { ext: "gif", contentType: "image/gif" },
  "image/webp": { ext: "webp", contentType: "image/webp" },
};

const IMAGE_CONTENT_TYPE_BY_EXT: Record<string, string> = {
  jpg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
};

const VIDEO_FORMATS: Record<string, MediaFormat> = {
  "video/mp4": { ext: "mp4", contentType: "video/mp4" },
  "video/webm": { ext: "webm", contentType: "video/webm" },
  "video/quicktime": { ext: "mov", contentType: "video/quicktime" },
};

const VIDEO_CONTENT_TYPE_BY_EXT: Record<string, string> = {
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
};

const AUDIO_FILENAME_PATTERN = /^[a-f0-9-]{36}\.(webm|ogg|m4a|mp3|wav)$/;
const IMAGE_FILENAME_PATTERN = /^[a-f0-9-]{36}\.(jpg|png|gif|webp)$/;
const VIDEO_FILENAME_PATTERN = /^[a-f0-9-]{36}\.(mp4|webm|mov)$/;

export function normalizeAudioMime(rawMime?: string | null): string {
  return (rawMime ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
}

export const normalizeMediaMime = normalizeAudioMime;

export function audioFormatFor(rawMime?: string | null): AudioFormat | null {
  const mime = normalizeAudioMime(rawMime);
  return AUDIO_FORMATS[mime] ?? null;
}

export function imageFormatFor(rawMime?: string | null): MediaFormat | null {
  const mime = normalizeMediaMime(rawMime);
  return IMAGE_FORMATS[mime] ?? null;
}

export function videoFormatFor(rawMime?: string | null): MediaFormat | null {
  const mime = normalizeMediaMime(rawMime);
  return VIDEO_FORMATS[mime] ?? null;
}

export function imageMaxBytes(): number {
  return env.MEDIA_IMAGE_MAX_BYTES ?? DEFAULT_IMAGE_MAX_BYTES;
}

export function videoMaxBytes(): number {
  return env.MEDIA_VIDEO_MAX_BYTES ?? DEFAULT_VIDEO_MAX_BYTES;
}

export function resolveMediaUploadDir(): string {
  return path.resolve(process.cwd(), env.MEDIA_UPLOAD_DIR);
}

export function isValidAudioFilename(filename: string): boolean {
  return AUDIO_FILENAME_PATTERN.test(filename);
}

export function isValidImageFilename(filename: string): boolean {
  return IMAGE_FILENAME_PATTERN.test(filename);
}

export function isValidVideoFilename(filename: string): boolean {
  return VIDEO_FILENAME_PATTERN.test(filename);
}

export function detectImageExt(buffer: Buffer): "jpg" | "png" | "gif" | "webp" | null {
  if (buffer.length < 4) return null;
  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return "jpg";
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return "png";
  }
  // GIF: GIF87a / GIF89a
  if (buffer.length >= 6) {
    const header = buffer.subarray(0, 6).toString("ascii");
    if (header === "GIF87a" || header === "GIF89a") {
      return "gif";
    }
  }
  // WebP: RIFF....WEBP
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
    buffer.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "webp";
  }
  return null;
}

export function detectVideoExt(buffer: Buffer): "mp4" | "webm" | "mov" | null {
  if (buffer.length < 4) return null;
  // WebM / EBML: 1A 45 DF A3
  if (
    buffer[0] === 0x1a &&
    buffer[1] === 0x45 &&
    buffer[2] === 0xdf &&
    buffer[3] === 0xa3
  ) {
    return "webm";
  }
  // ISO Base Media File Format (MP4 / MOV): "ftyp" em offset 4..8
  if (buffer.length >= 12 && buffer.subarray(4, 8).toString("ascii") === "ftyp") {
    const majorBrand = buffer.subarray(8, 12).toString("ascii");
    if (majorBrand === "qt  ") return "mov";
    return "mp4";
  }
  return null;
}

export class AudioTooLargeError extends PayloadTooLargeError {
  constructor() {
    super("Arquivo de áudio muito grande (máximo 10 MB)");
  }
}

export class MediaTooLargeError extends PayloadTooLargeError {
  constructor(label: string, maxBytes: number) {
    const maxMb = Math.max(1, Math.round(maxBytes / (1024 * 1024)));
    super(`${label} muito grande (máximo ${maxMb} MB)`);
  }
}

export async function saveAudioUpload(
  buffer: Buffer,
  rawMime?: string | null
): Promise<{
  url: string;
  mimeType: string;
  size: number;
}> {
  const format = audioFormatFor(rawMime);
  if (!format) {
    throw new SchemaValidationError(
      "Formato de áudio não suportado. Use webm, ogg, mp4/m4a, mp3 ou wav."
    );
  }
  if (!buffer.length) {
    throw new SchemaValidationError("Arquivo de áudio vazio");
  }
  if (buffer.length > AUDIO_MAX_BYTES) {
    throw new AudioTooLargeError();
  }

  const dir = resolveMediaUploadDir();
  await mkdir(dir, { recursive: true });
  const filename = `${randomUUID()}.${format.ext}`;
  await writeFile(path.join(dir, filename), buffer);

  return {
    url: `/media/audio/${filename}`,
    mimeType: format.contentType,
    size: buffer.length,
  };
}

export async function readAudioUpload(filename: string): Promise<{
  buffer: Buffer;
  contentType: string;
  size: number;
}> {
  if (!isValidAudioFilename(filename)) {
    throw new NotFoundError("Áudio não encontrado");
  }
  const ext = filename.split(".").pop() ?? "";
  const contentType = CONTENT_TYPE_BY_EXT[ext];
  if (!contentType) {
    throw new NotFoundError("Áudio não encontrado");
  }
  const filePath = path.join(resolveMediaUploadDir(), filename);
  try {
    const fileStat = await stat(filePath);
    if (!fileStat.isFile()) throw new NotFoundError("Áudio não encontrado");
    return {
      buffer: await readFile(filePath),
      contentType,
      size: fileStat.size,
    };
  } catch (err) {
    if (err instanceof NotFoundError) throw err;
    throw new NotFoundError("Áudio não encontrado");
  }
}

export async function saveImageUpload(
  buffer: Buffer,
  rawMime?: string | null
): Promise<{
  url: string;
  mimeType: string;
  size: number;
}> {
  const format = imageFormatFor(rawMime);
  if (!format) {
    throw new SchemaValidationError(
      "Formato de imagem não suportado. Use JPG, PNG, GIF ou WebP."
    );
  }
  if (!buffer.length) {
    throw new SchemaValidationError("Arquivo de imagem vazio");
  }
  const maxBytes = imageMaxBytes();
  if (buffer.length > maxBytes) {
    throw new MediaTooLargeError("Imagem", maxBytes);
  }
  const detectedExt = detectImageExt(buffer);
  if (!detectedExt || detectedExt !== format.ext) {
    throw new SchemaValidationError(
      "Conteúdo do arquivo não corresponde a uma imagem válida."
    );
  }

  const dir = path.join(resolveMediaUploadDir(), "images");
  await mkdir(dir, { recursive: true });
  const filename = `${randomUUID()}.${format.ext}`;
  await writeFile(path.join(dir, filename), buffer);

  return {
    url: `/media/image/${filename}`,
    mimeType: format.contentType,
    size: buffer.length,
  };
}

export async function readImageUpload(filename: string): Promise<{
  buffer: Buffer;
  contentType: string;
  size: number;
}> {
  if (!isValidImageFilename(filename)) {
    throw new NotFoundError("Imagem não encontrada");
  }
  const ext = filename.split(".").pop() ?? "";
  const contentType = IMAGE_CONTENT_TYPE_BY_EXT[ext];
  if (!contentType) {
    throw new NotFoundError("Imagem não encontrada");
  }
  const filePath = path.join(resolveMediaUploadDir(), "images", filename);
  try {
    const fileStat = await stat(filePath);
    if (!fileStat.isFile()) throw new NotFoundError("Imagem não encontrada");
    return {
      buffer: await readFile(filePath),
      contentType,
      size: fileStat.size,
    };
  } catch (err) {
    if (err instanceof NotFoundError) throw err;
    throw new NotFoundError("Imagem não encontrada");
  }
}

export async function saveVideoUpload(
  buffer: Buffer,
  rawMime?: string | null
): Promise<{
  url: string;
  mimeType: string;
  size: number;
}> {
  const format = videoFormatFor(rawMime);
  if (!format) {
    throw new SchemaValidationError(
      "Formato de vídeo não suportado. Use MP4, WebM ou MOV."
    );
  }
  if (!buffer.length) {
    throw new SchemaValidationError("Arquivo de vídeo vazio");
  }
  const maxBytes = videoMaxBytes();
  if (buffer.length > maxBytes) {
    throw new MediaTooLargeError("Vídeo", maxBytes);
  }
  const detectedExt = detectVideoExt(buffer);
  const compatible =
    detectedExt === format.ext ||
    (format.ext === "mov" && detectedExt === "mp4");
  if (!detectedExt || !compatible) {
    throw new SchemaValidationError(
      "Conteúdo do arquivo não corresponde a um vídeo válido."
    );
  }

  const dir = path.join(resolveMediaUploadDir(), "videos");
  await mkdir(dir, { recursive: true });
  const filename = `${randomUUID()}.${format.ext}`;
  await writeFile(path.join(dir, filename), buffer);

  return {
    url: `/media/video/${filename}`,
    mimeType: format.contentType,
    size: buffer.length,
  };
}

export async function getVideoUploadMeta(filename: string): Promise<{
  filePath: string;
  contentType: string;
  size: number;
}> {
  if (!isValidVideoFilename(filename)) {
    throw new NotFoundError("Vídeo não encontrado");
  }
  const ext = filename.split(".").pop() ?? "";
  const contentType = VIDEO_CONTENT_TYPE_BY_EXT[ext];
  if (!contentType) {
    throw new NotFoundError("Vídeo não encontrado");
  }
  const filePath = path.join(resolveMediaUploadDir(), "videos", filename);
  try {
    const fileStat = await stat(filePath);
    if (!fileStat.isFile()) throw new NotFoundError("Vídeo não encontrado");
    return {
      filePath,
      contentType,
      size: fileStat.size,
    };
  } catch (err) {
    if (err instanceof NotFoundError) throw err;
    throw new NotFoundError("Vídeo não encontrado");
  }
}
