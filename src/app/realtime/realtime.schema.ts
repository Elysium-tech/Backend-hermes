import { z } from "zod";
import { ASSIGNABLE_ROLES } from "../permissions";
import {
  GUILD_SLUG_MAX_LENGTH,
  GUILD_SLUG_MIN_LENGTH,
  GUILD_SLUG_PATTERN,
  isReservedGuildSlug,
} from "../utils/guild-slug";

const AUDIO_URL_PATTERN =
  /^\/media\/audio\/[a-f0-9-]{36}\.(webm|ogg|m4a|mp3|wav)$/;

export const audioAttachmentSchema = z.object({
  url: z
    .string()
    .regex(AUDIO_URL_PATTERN, "Referência de áudio inválida"),
  durationMs: z.coerce
    .number()
    .int("Duração inválida")
    .min(1, "Duração inválida")
    .max(600_000, "Áudio deve ter no máximo 10 minutos"),
  mimeType: z.string().max(100).optional(),
});

export type AudioAttachmentInput = z.infer<typeof audioAttachmentSchema>;

function refineTextOrAudio(
  data: { content: string; audio?: AudioAttachmentInput },
  ctx: z.RefinementCtx
) {
  const hasText = data.content.trim().length > 0;
  if (!hasText && !data.audio) {
    ctx.addIssue({
      code: "custom",
      message: "Conteúdo ou áudio é obrigatório",
      path: ["content"],
    });
  }
}

const messageContentFields = {
  content: z
    .string()
    .max(2000, "Conteúdo deve ter no máximo 2000 caracteres")
    .default(""),
  audio: audioAttachmentSchema.optional(),
};

export const sendMessageSchema = z
  .object({
    channelId: z.string().min(1, "channelId é obrigatório"),
    clientMessageId: z.string().min(1, "clientMessageId é obrigatório"),
    replyToId: z.string().min(1, "replyToId inválido").optional(),
    ...messageContentFields,
  })
  .superRefine(refineTextOrAudio);

export type SendMessageInput = z.infer<typeof sendMessageSchema>;

/** Corpo do POST /channels/:id/messages — mesma validação do socket, channelId vem da URL. */
export const postMessageBodySchema = z
  .object({
    clientMessageId: z.string().min(1, "clientMessageId é obrigatório"),
    replyToId: z.string().min(1, "replyToId inválido").optional(),
    ...messageContentFields,
  })
  .superRefine(refineTextOrAudio);

export type PostMessageBody = z.infer<typeof postMessageBodySchema>;

/** Corpo do PATCH /channels/:id/messages/:messageId — edição de mensagem de texto. */
export const editMessageBodySchema = z.object({
  content: z
    .string()
    .trim()
    .min(1, "Conteúdo é obrigatório")
    .max(2000, "Conteúdo deve ter no máximo 2000 caracteres"),
});

export type EditMessageBody = z.infer<typeof editMessageBodySchema>;

export const markChannelReadSchema = z.object({
  lastReadMessageId: z.string().min(1).optional(),
});

export type MarkChannelReadInput = z.infer<typeof markChannelReadSchema>;

export const joinChannelSchema = z.object({
  channelId: z.string().min(1, "channelId é obrigatório"),
});

export const historyQuerySchema = z.object({
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const guildSlugSchema = z
  .string()
  .trim()
  .min(
    GUILD_SLUG_MIN_LENGTH,
    `Slug deve ter no mínimo ${GUILD_SLUG_MIN_LENGTH} caracteres`
  )
  .max(
    GUILD_SLUG_MAX_LENGTH,
    `Slug deve ter no máximo ${GUILD_SLUG_MAX_LENGTH} caracteres`
  )
  .regex(
    GUILD_SLUG_PATTERN,
    "Slug deve conter apenas letras minúsculas, números e hífens"
  )
  .refine((value) => !isReservedGuildSlug(value), "Este slug é reservado");

export const guildIconUrlSchema = z
  .union([z.string(), z.null()])
  .transform((value) => {
    if (value === null) return null;
    const trimmed = value.trim();
    return trimmed === "" ? null : trimmed;
  })
  .refine((value) => value === null || value.length <= 500, {
    message: "URL da imagem deve ter no máximo 500 caracteres",
  })
  .refine((value) => {
    if (value === null) return true;
    try {
      const parsed = new URL(value);
      return parsed.protocol === "http:" || parsed.protocol === "https:";
    } catch {
      return false;
    }
  }, "URL da imagem deve ser http(s) válida");

export const createGuildSchema = z.object({
  name: z.string().min(2, "Nome deve ter no mínimo 2 caracteres").max(50),
  description: z.string().max(500).optional(),
  iconUrl: guildIconUrlSchema.optional(),
});

export type CreateGuildInput = z.infer<typeof createGuildSchema>;

export const createChannelSchema = z.object({
  guildId: z.string().min(1, "guildId é obrigatório"),
  name: z.string().min(2, "Nome deve ter no mínimo 2 caracteres").max(50),
  topic: z.string().max(500).optional(),
  type: z.string().default("TEXT"),
});

export type CreateChannelInput = z.infer<typeof createChannelSchema>;

export const assignableRoleSchema = z.enum(ASSIGNABLE_ROLES, {
  message: "Papel inválido (use ADMIN, MODERATOR ou MEMBER)",
});

export const addMemberSchema = z.object({
  userId: z.string().min(1, "userId é obrigatório"),
  role: assignableRoleSchema.default("MEMBER"),
});

export type AddMemberInput = z.infer<typeof addMemberSchema>;

/** PATCH /guilds/:id/members/:userId — papel no servidor. */
export const updateMemberRoleSchema = z.object({
  role: assignableRoleSchema,
});

export type UpdateMemberRoleInput = z.infer<typeof updateMemberRoleSchema>;

/** PATCH /guilds/:id/owner — transferência de propriedade. */
export const transferOwnershipSchema = z.object({
  userId: z.string().min(1, "userId é obrigatório"),
});

export type TransferOwnershipInput = z.infer<typeof transferOwnershipSchema>;

/** PATCH /guilds/:id — edição do servidor. */
export const updateGuildSchema = z
  .object({
    name: z.string().min(2, "Nome deve ter no mínimo 2 caracteres").max(50).optional(),
    slug: guildSlugSchema.optional(),
    description: z.string().max(500).optional(),
    iconUrl: guildIconUrlSchema.optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: "Informe ao menos um campo para atualizar",
  });

export type UpdateGuildInput = z.infer<typeof updateGuildSchema>;

/** PATCH /channels/:id — edição do canal. */
export const updateChannelSchema = z
  .object({
    name: z.string().min(2, "Nome deve ter no mínimo 2 caracteres").max(50).optional(),
    topic: z.string().max(500).optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: "Informe ao menos um campo para atualizar",
  });

export type UpdateChannelInput = z.infer<typeof updateChannelSchema>;

export const createInviteSchema = z.object({
  expiresInHours: z.coerce.number().int().positive().default(168),
  maxUses: z.coerce.number().int().positive().optional(),
});

/** WebRTC signaling: entrada na room de call por guild+canal. */
export const callJoinSchema = z.object({
  guildId: z.string().min(1, "guildId é obrigatório"),
  channelId: z.string().min(1, "channelId é obrigatório"),
  userId: z.string().min(1, "userId é obrigatório"),
});

export type CallJoinInput = z.infer<typeof callJoinSchema>;

/** SDP/ICE relay entre peers: offer/answer/candidate. */
export const callSignalSchema = z.object({
  from: z.string().min(1, "from é obrigatório"),
  to: z.string().min(1, "to é obrigatório"),
  type: z.string().min(1, "type é obrigatório"),
  data: z.unknown().optional(),
});

export type CallSignalInput = z.infer<typeof callSignalSchema>;

export const callLeaveSchema = z.object({
  room: z.string().min(1, "room é obrigatório"),
});

export type CallLeaveInput = z.infer<typeof callLeaveSchema>;

/** Chat efêmero da chamada: só participantes da room ativa. */
export const callChatSendSchema = z
  .object({
    clientMessageId: z.string().min(1, "clientMessageId é obrigatório"),
    ...messageContentFields,
  })
  .superRefine(refineTextOrAudio);

export type CallChatSendInput = z.infer<typeof callChatSendSchema>;

export const presenceStatusSchema = z.enum([
  "ONLINE",
  "IDLE",
  "DO_NOT_DISTURB",
  "OFFLINE",
]);

export type PresenceStatus = z.infer<typeof presenceStatusSchema>;

export const presenceSetSchema = z.object({
  status: presenceStatusSchema,
});

export type PresenceSetInput = z.infer<typeof presenceSetSchema>;

export type CreateInviteInput = z.infer<typeof createInviteSchema>;
