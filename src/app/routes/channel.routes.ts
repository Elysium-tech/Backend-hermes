import { Router, type Request, type Response, type NextFunction } from "express";
import { authMiddleware } from "../middlewares/auth-middleware";
import { ApiResponseFactory } from "../@types/api/response.factory";
import { SchemaValidationError } from "../@types/errors/schema-validation-error";
import {
  addMemberSchema,
  createChannelSchema,
  editMessageBodySchema,
  historyQuerySchema,
  markChannelReadSchema,
  postMessageBodySchema,
  toggleReactionBodySchema,
  updateChannelSchema,
} from "../realtime/realtime.schema";
import {
  addChannelMember,
  clearChannelMessages,
  createChannel,
  deleteChannel,
  deleteChannelMessage,
  editChannelMessage,
  listChannelMembers,
  listChannelMessages,
  markChannelRead,
  notifyChannelUnread,
  sendChannelMessage,
  toggleMessageReaction,
  updateChannel,
} from "../realtime/realtime.service";
import { emitToGuild } from "../realtime/socket";
import { emitChannelEvent, emitUserEvent } from "../realtime/events";

export const channelRoutes = Router();

channelRoutes.post(
  "/",
  authMiddleware,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = createChannelSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new SchemaValidationError(
          parsed.error.issues[0]?.message || "Dados inválidos"
        );
      }
      const channel = await createChannel(req.user!.id, parsed.data);
      return res
        .status(201)
        .json(ApiResponseFactory.success(channel, "Canal criado", 201));
    } catch (err) {
      next(err);
    }
  }
);

channelRoutes.post(
  "/:id/members",
  authMiddleware,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = addMemberSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new SchemaValidationError(
          parsed.error.issues[0]?.message || "Dados inválidos"
        );
      }
      const member = await addChannelMember(
        req.user!.id,
        req.params.id as string,
        parsed.data
      );
      return res
        .status(201)
        .json(ApiResponseFactory.success(member, "Membro adicionado", 201));
    } catch (err) {
      next(err);
    }
  }
);

channelRoutes.get(
  "/:id/members",
  authMiddleware,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await listChannelMembers(
        req.params.id as string,
        req.user!.id
      );
      return res
        .status(200)
        .json(ApiResponseFactory.success(result, "Membros listados"));
    } catch (err) {
      next(err);
    }
  }
);

channelRoutes.get(
  "/:id/messages",
  authMiddleware,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = historyQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        throw new SchemaValidationError(
          parsed.error.issues[0]?.message || "Query inválida"
        );
      }
      const result = await listChannelMessages({
        channelId: req.params.id as string,
        userId: req.user!.id,
        cursor: parsed.data.cursor,
        limit: parsed.data.limit,
      });
      return res
        .status(200)
        .json(ApiResponseFactory.success(result, "Histórico carregado"));
    } catch (err) {
      next(err);
    }
  }
);

// POST /channels/:id/read — marca o canal como lido e zera unread/mention.
channelRoutes.post(
  "/:id/read",
  authMiddleware,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = markChannelReadSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        throw new SchemaValidationError(
          parsed.error.issues[0]?.message || "Dados inválidos"
        );
      }
      const channelId = req.params.id as string;
      const result = await markChannelRead(req.user!.id, channelId, parsed.data);
      emitUserEvent(req.user!.id, "channel:read", result);
      return res
        .status(200)
        .json(ApiResponseFactory.success(result, "Canal marcado como lido"));
    } catch (err) {
      next(err);
    }
  }
);

// POST /channels/:id/messages — fallback REST do frontend (sem emit socket).
// Mesma validação zod e idempotência clientMessageId do message:send.
channelRoutes.post(
  "/:id/messages",
  authMiddleware,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = postMessageBodySchema.safeParse(req.body);
      if (!parsed.success) {
        throw new SchemaValidationError(
          parsed.error.issues[0]?.message || "Dados inválidos"
        );
      }
      const { message, deduplicated } = await sendChannelMessage({
        channelId: req.params.id as string,
        authorId: req.user!.id,
        content: parsed.data.content,
        clientMessageId: parsed.data.clientMessageId,
        audio: parsed.data.audio,
        attachments: parsed.data.attachments,
        replyToId: parsed.data.replyToId,
      });
      if (!deduplicated) void notifyChannelUnread(req.params.id as string).catch(() => undefined);
      const status = deduplicated ? 200 : 201;
      return res
        .status(status)
        .json(
          ApiResponseFactory.success(
            { message, deduplicated },
            deduplicated ? "Mensagem já enviada" : "Mensagem enviada",
            status
          )
        );
    } catch (err) {
      next(err);
    }
  }
);

// POST /channels/:id/clear — limpa até 100 mensagens recentes (ADMIN/OWNER).
channelRoutes.post(
  "/:id/clear",
  authMiddleware,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const channelId = req.params.id as string;
      const result = await clearChannelMessages({
        channelId,
        userId: req.user!.id,
      });
      if (result.cleared > 0) {
        emitChannelEvent(channelId, "channel:cleared", result);
        void notifyChannelUnread(channelId).catch(() => undefined);
      }
      return res.status(200).json(
        ApiResponseFactory.success(
          result,
          result.cleared === 0
            ? "Nenhuma mensagem para limpar"
            : `${result.cleared} ${result.cleared === 1 ? "mensagem apagada" : "mensagens apagadas"}`
        )
      );
    } catch (err) {
      next(err);
    }
  }
);

channelRoutes.post(
  "/:id/messages/:messageId/reactions",
  authMiddleware,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = toggleReactionBodySchema.safeParse(req.body);
      if (!parsed.success) {
        throw new SchemaValidationError(
          parsed.error.issues[0]?.message || "Dados inválidos"
        );
      }
      const channelId = req.params.id as string;
      const message = await toggleMessageReaction({
        channelId,
        messageId: req.params.messageId as string,
        userId: req.user!.id,
        emoji: parsed.data.emoji,
      });
      emitChannelEvent(channelId, "message:updated", message);
      return res
        .status(200)
        .json(ApiResponseFactory.success(message, "Reação atualizada"));
    } catch (err) {
      next(err);
    }
  }
);

channelRoutes.patch(
  "/:id/messages/:messageId",
  authMiddleware,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = editMessageBodySchema.safeParse(req.body);
      if (!parsed.success) {
        throw new SchemaValidationError(
          parsed.error.issues[0]?.message || "Dados inválidos"
        );
      }
      const channelId = req.params.id as string;
      const message = await editChannelMessage({
        channelId,
        messageId: req.params.messageId as string,
        userId: req.user!.id,
        content: parsed.data.content,
        removeAttachmentIds: parsed.data.removeAttachmentIds,
      });
      emitChannelEvent(channelId, "message:updated", message);
      void notifyChannelUnread(channelId).catch(() => undefined);
      return res
        .status(200)
        .json(ApiResponseFactory.success(message, "Mensagem atualizada"));
    } catch (err) {
      next(err);
    }
  }
);

channelRoutes.delete(
  "/:id/messages/:messageId",
  authMiddleware,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const channelId = req.params.id as string;
      const message = await deleteChannelMessage({
        channelId,
        messageId: req.params.messageId as string,
        userId: req.user!.id,
      });
      emitChannelEvent(channelId, "message:deleted", message);
      void notifyChannelUnread(channelId).catch(() => undefined);
      return res
        .status(200)
        .json(ApiResponseFactory.success(message, "Mensagem apagada"));
    } catch (err) {
      next(err);
    }
  }
);

channelRoutes.patch(
  "/:id",
  authMiddleware,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = updateChannelSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new SchemaValidationError(
          parsed.error.issues[0]?.message || "Dados inválidos"
        );
      }
      const updated = await updateChannel(
        req.user!.id,
        req.params.id as string,
        parsed.data
      );
      emitToGuild(updated.guildId, "channel:updated", {
        id: updated.id,
        guildId: updated.guildId,
        name: updated.name,
        topic: updated.topic,
        categoryId: updated.categoryId,
      });
      return res
        .status(200)
        .json(ApiResponseFactory.success(updated, "Canal atualizado"));
    } catch (err) {
      next(err);
    }
  }
);

channelRoutes.delete(
  "/:id",
  authMiddleware,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await deleteChannel(req.user!.id, req.params.id as string);
      emitToGuild(result.guildId, "channel:deleted", {
        id: result.id,
        guildId: result.guildId,
      });
      return res
        .status(200)
        .json(ApiResponseFactory.success(result, "Canal apagado"));
    } catch (err) {
      next(err);
    }
  }
);
