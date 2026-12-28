import { randomUUID } from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { env } from "../config";
import { SchemaValidationError } from "../@types/errors/schema-validation-error";
import { PayloadTooLargeError } from "../@types/errors/payload-too-large-error";
import { NotFoundError } from "../@types/errors/not-found-error";

export const AUDIO_MAX_BYTES = 10 * 1024 * 1024;

type AudioFormat = { ext: string; contentType: string };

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

const AUDIO_FILENAME_PATTERN = /^[a-f0-9-]{36}\.(webm|ogg|m4a|mp3|wav)$/;

export function normalizeAudioMime(rawMime?: string | null): string {
  return (rawMime ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
}

export function audioFormatFor(rawMime?: string | null): AudioFormat | null {
  const mime = normalizeAudioMime(rawMime);
  return AUDIO_FORMATS[mime] ?? null;
}

export function resolveMediaUploadDir(): string {
  return path.resolve(process.cwd(), env.MEDIA_UPLOAD_DIR);
}

export function isValidAudioFilename(filename: string): boolean {
  return AUDIO_FILENAME_PATTERN.test(filename);
}

export class AudioTooLargeError extends PayloadTooLargeError {
  constructor() {
    super("Arquivo de áudio muito grande (máximo 10 MB)");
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
