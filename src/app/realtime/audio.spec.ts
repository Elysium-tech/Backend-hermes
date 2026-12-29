import { describe, it, expect, afterEach } from "vitest";
import { rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  callChatSendSchema,
  postMessageBodySchema,
  sendMessageSchema,
} from "./realtime.schema";
import {
  appendCallChatMessage,
  joinCallParticipant,
  listCallChatMessages,
  resetCallRooms,
  roomForCall,
} from "./call.service";
import {
  audioFormatFor,
  normalizeAudioMime,
  readAudioUpload,
  saveAudioUpload,
} from "./media.service";
import { env } from "../config";

const VALID_AUDIO = {
  url: "/media/audio/123e4567-e89b-12d3-a456-426614174000.webm",
  durationMs: 3400,
  mimeType: "audio/webm",
};

describe("mensagens de áudio (schemas)", () => {
  it("aceita áudio sem texto no message:send, POST e chat da call", () => {
    expect(
      sendMessageSchema.safeParse({
        channelId: "ch-1",
        clientMessageId: "c-1",
        audio: VALID_AUDIO,
      }).success
    ).toBe(true);
    expect(
      postMessageBodySchema.safeParse({
        clientMessageId: "c-1",
        content: "",
        audio: VALID_AUDIO,
      }).success
    ).toBe(true);
    expect(
      callChatSendSchema.safeParse({
        clientMessageId: "c-1",
        audio: VALID_AUDIO,
      }).success
    ).toBe(true);
  });

  it("rejeita mensagem sem texto e sem áudio", () => {
    expect(
      postMessageBodySchema.safeParse({ clientMessageId: "c-1", content: "  " })
        .success
    ).toBe(false);
    expect(
      callChatSendSchema.safeParse({ clientMessageId: "c-1", content: "" })
        .success
    ).toBe(false);
  });

  it("rejeita URL de áudio fora do upload local", () => {
    expect(
      postMessageBodySchema.safeParse({
        clientMessageId: "c-1",
        audio: { ...VALID_AUDIO, url: "https://evil.example/audio.webm" },
      }).success
    ).toBe(false);
  });

  it("rejeita duração inválida", () => {
    expect(
      callChatSendSchema.safeParse({
        clientMessageId: "c-1",
        audio: { ...VALID_AUDIO, durationMs: 0 },
      }).success
    ).toBe(false);
  });
});

describe("chat da chamada com áudio", () => {
  afterEach(() => resetCallRooms());

  it("persiste kind/audioUrl/audioDurationMs e devolve no histórico", () => {
    const room = roomForCall("g-1", "ch-1");
    joinCallParticipant({
      room,
      guildId: "g-1",
      channelId: "ch-1",
      userId: "user-1",
      socketId: "socket-1",
      displayName: "Ada",
      username: "ada",
    });
    const { message } = appendCallChatMessage(room, {
      clientMessageId: "c-audio",
      userId: "user-1",
      displayName: "Ada",
      username: "ada",
      content: "",
      audio: { url: VALID_AUDIO.url, durationMs: VALID_AUDIO.durationMs },
    });
    expect(message).toMatchObject({
      kind: "AUDIO",
      audioUrl: VALID_AUDIO.url,
      audioDurationMs: VALID_AUDIO.durationMs,
      content: "",
    });
    expect(listCallChatMessages(room)).toHaveLength(1);
  });
});

describe("media.service (upload/leitura de áudio)", () => {
  const previousDir = env.MEDIA_UPLOAD_DIR;
  const tempDir = path.join(os.tmpdir(), `hermes-audio-test-${Date.now()}`);

  afterEach(async () => {
    env.MEDIA_UPLOAD_DIR = previousDir;
    await rm(tempDir, { recursive: true, force: true });
  });

  it("normaliza MIME com codecs e reconhece formatos suportados", () => {
    expect(normalizeAudioMime("audio/webm;codecs=opus")).toBe("audio/webm");
    expect(audioFormatFor("audio/webm;codecs=opus")).toEqual({
      ext: "webm",
      contentType: "audio/webm",
    });
    expect(audioFormatFor("application/octet-stream")).toBeNull();
  });

  it("salva o buffer e lê de volta pelo filename opaco", async () => {
    env.MEDIA_UPLOAD_DIR = tempDir;
    const payload = Buffer.from("fake-webm-audio");
    const saved = await saveAudioUpload(payload, "audio/webm;codecs=opus");
    expect(saved.url).toMatch(/^\/media\/audio\/[a-f0-9-]{36}\.webm$/);
    expect(saved.mimeType).toBe("audio/webm");
    expect(saved.size).toBe(payload.length);

    const filename = saved.url.split("/").pop() as string;
    const read = await readAudioUpload(filename);
    expect(read.buffer.equals(payload)).toBe(true);
    expect(read.contentType).toBe("audio/webm");
  });

  it("rejeita buffer vazio, MIME inválido e filename com path traversal", async () => {
    env.MEDIA_UPLOAD_DIR = tempDir;
    await expect(saveAudioUpload(Buffer.alloc(0), "audio/webm")).rejects.toThrow(
      "Arquivo de áudio vazio"
    );
    await expect(
      saveAudioUpload(Buffer.from("x"), "image/png")
    ).rejects.toThrow("Formato de áudio não suportado");
    await expect(readAudioUpload("../etc/passwd")).rejects.toThrow(
      "Áudio não encontrado"
    );
  });
});
