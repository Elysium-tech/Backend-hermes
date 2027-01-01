import { describe, expect, it } from "vitest";
import {
  sendMessageSchema,
  callChatSendSchema,
  editMessageBodySchema,
} from "./realtime.schema";
import { toMessageDTO } from "./realtime.service";
import { appendCallChatMessage, joinCallParticipant, resetCallRooms } from "./call.service";

describe("MessageAttachment (Issue #30)", () => {
  it("valida anexos de imagem e vídeo sem texto obrigatório", () => {
    const validImage = {
      type: "IMAGE" as const,
      url: "/media/image/11111111-2222-3333-4444-555555555555.png",
      mimeType: "image/png",
      size: 2048,
      width: 800,
      height: 600,
    };
    const validVideo = {
      type: "VIDEO" as const,
      url: "/media/video/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.mp4",
      mimeType: "video/mp4",
      size: 102400,
      durationMs: 12000,
    };

    expect(
      sendMessageSchema.safeParse({
        channelId: "ch-1",
        clientMessageId: "c-1",
        content: "",
        attachments: [validImage],
      }).success,
    ).toBe(true);

    expect(
      callChatSendSchema.safeParse({
        clientMessageId: "c-2",
        content: "",
        attachments: [validVideo],
      }).success,
    ).toBe(true);

    expect(
      sendMessageSchema.safeParse({
        channelId: "ch-1",
        clientMessageId: "c-3",
        content: "",
        attachments: [{ ...validImage, url: "https://external.example/a.png" }],
      }).success,
    ).toBe(false);
  });

  it("toMessageDTO inclui attachments e limpa anexos quando mensagem é apagada", () => {
    const base = {
      id: "m-1",
      channelId: "ch-1",
      authorId: "u-1",
      clientMessageId: "c-1",
      content: "Olha essa foto",
      kind: "IMAGE",
      attachments: [
        {
          id: "att-1",
          type: "IMAGE",
          url: "/media/image/11111111-2222-3333-4444-555555555555.png",
          mimeType: "image/png",
          size: 2048,
          width: 800,
          height: 600,
          durationMs: null,
        },
      ],
      createdAt: new Date("2027-01-01T12:00:00.000Z"),
      updatedAt: new Date("2027-01-01T12:00:00.000Z"),
    };

    const dto = toMessageDTO(base);
    expect(dto.kind).toBe("IMAGE");
    expect(dto.attachments).toHaveLength(1);
    expect(dto.attachments[0]?.url).toBe(
      "/media/image/11111111-2222-3333-4444-555555555555.png",
    );

    const deletedDto = toMessageDTO({ ...base, deletedAt: new Date() });
    expect(deletedDto.attachments).toEqual([]);
  });

  it("appendCallChatMessage preserva attachments de vídeo/imagem", () => {
    resetCallRooms();
    joinCallParticipant({
      room: "call:g-1:ch-1",
      guildId: "g-1",
      channelId: "ch-1",
      userId: "u-1",
      socketId: "s-1",
      displayName: "Jonas",
      username: "jonas",
    });

    const { message } = appendCallChatMessage("call:g-1:ch-1", {
      clientMessageId: "c-1",
      userId: "u-1",
      displayName: "Jonas",
      username: "jonas",
      content: "",
      attachments: [
        {
          type: "VIDEO",
          url: "/media/video/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.mp4",
          mimeType: "video/mp4",
          size: 50000,
          durationMs: 4200,
        },
      ],
    });

    expect(message.kind).toBe("VIDEO");
    expect(message.attachments).toHaveLength(1);
    expect(message.attachments[0]?.type).toBe("VIDEO");
    resetCallRooms();
  });

  it("editMessageBodySchema permite remover anexos mantendo ou não texto", () => {
    expect(
      editMessageBodySchema.safeParse({
        content: "",
        removeAttachmentIds: ["att-1"],
      }).success,
    ).toBe(true);

    expect(
      editMessageBodySchema.safeParse({
        content: "",
      }).success,
    ).toBe(false);
  });
});
