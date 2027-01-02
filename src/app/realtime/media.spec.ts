import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const { tempDir } = vi.hoisted(() => {
  const fs = require("node:fs");
  const os = require("node:os");
  const path = require("node:path");
  return {
    tempDir: fs.mkdtempSync(path.join(os.tmpdir(), "hermes-media-test-")),
  };
});

vi.mock("../config", () => ({
  env: {
    MEDIA_UPLOAD_DIR: tempDir,
    MEDIA_IMAGE_MAX_BYTES: 1024,
    MEDIA_VIDEO_MAX_BYTES: 2048,
  },
}));

import {
  getVideoUploadMeta,
  readImageUpload,
  saveImageUpload,
  saveVideoUpload,
} from "./media.service";

const VALID_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);
const VALID_MP4 = Buffer.concat([
  Buffer.from([0x00, 0x00, 0x00, 0x18]),
  Buffer.from("ftypisom", "ascii"),
  Buffer.alloc(16, 0),
]);
const VALID_WEBM = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81]);

describe("media.service (imagens e vídeos)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterAll(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("salva e lê imagem válida por magic bytes", async () => {
    const saved = await saveImageUpload(VALID_PNG, "image/png");
    expect(saved.url).toMatch(/^\/media\/image\/[a-f0-9-]{36}\.png$/);
    expect(saved.mimeType).toBe("image/png");

    const filename = saved.url.split("/").pop()!;
    const read = await readImageUpload(filename);
    expect(read.contentType).toBe("image/png");
    expect(read.buffer.equals(VALID_PNG)).toBe(true);
  });

  it("rejeita imagem com magic bytes falsificados ou acima do limite", async () => {
    await expect(
      saveImageUpload(Buffer.from("not-a-png"), "image/png")
    ).rejects.toThrow(/não corresponde/i);

    const oversized = Buffer.concat([VALID_PNG, Buffer.alloc(1025, 1)]);
    await expect(saveImageUpload(oversized, "image/png")).rejects.toThrow(/máximo/i);
  });

  it("salva e resolve metadados de vídeo válido (MP4 e WebM)", async () => {
    const mp4 = await saveVideoUpload(VALID_MP4, "video/mp4");
    expect(mp4.url).toMatch(/^\/media\/video\/[a-f0-9-]{36}\.mp4$/);

    const meta = await getVideoUploadMeta(mp4.url.split("/").pop()!);
    expect(meta.contentType).toBe("video/mp4");
    expect(meta.size).toBe(VALID_MP4.length);

    const webm = await saveVideoUpload(VALID_WEBM, "video/webm");
    expect(webm.url).toMatch(/^\/media\/video\/[a-f0-9-]{36}\.webm$/);
  });

  it("rejeita vídeo com magic bytes inválidos, acima do limite e path traversal", async () => {
    await expect(
      saveVideoUpload(Buffer.from("fake-video-bytes"), "video/mp4")
    ).rejects.toThrow(/não corresponde/i);

    const oversized = Buffer.concat([VALID_MP4, Buffer.alloc(2049, 1)]);
    await expect(saveVideoUpload(oversized, "video/mp4")).rejects.toThrow(/máximo/i);

    await expect(readImageUpload("../secret.png")).rejects.toThrow(/não encontrada/i);
    await expect(getVideoUploadMeta("../secret.mp4")).rejects.toThrow(/não encontrado/i);
  });
});
