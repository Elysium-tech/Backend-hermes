import { Router, type Request, type Response, type NextFunction } from "express";
import { authMiddleware } from "../middlewares/auth-middleware";
import { ApiResponseFactory } from "../@types/api/response.factory";
import { SchemaValidationError } from "../@types/errors/schema-validation-error";
import {
  createGuildSchema,
  createInviteSchema,
  transferOwnershipSchema,
  updateGuildSchema,
  updateMemberRoleSchema,
} from "../realtime/realtime.schema";
import {
  createGuild,
  createInvite,
  deleteGuild,
  listGuildMembers,
  listGuildsForUser,
  removeGuildMember,
  transferGuildOwnership,
  updateGuild,
  updateGuildMemberRole,
} from "../realtime/realtime.service";
import { listGuildCallParticipantsForUser } from "../realtime/call.service";

export const guildRoutes = Router();

guildRoutes.get(
  "/",
  authMiddleware,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const guilds = await listGuildsForUser(req.user!.id);
      return res
        .status(200)
        .json(ApiResponseFactory.success(guilds, "Servidores carregados"));
    } catch (err) {
      next(err);
    }
  }
);

guildRoutes.post(
  "/",
  authMiddleware,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = createGuildSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new SchemaValidationError(
          parsed.error.issues[0]?.message || "Dados inválidos"
        );
      }
      const result = await createGuild(req.user!.id, parsed.data);
      return res
        .status(201)
        .json(ApiResponseFactory.success(result, "Servidor criado", 201));
    } catch (err) {
      next(err);
    }
  }
);

guildRoutes.patch(
  "/:id",
  authMiddleware,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = updateGuildSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new SchemaValidationError(
          parsed.error.issues[0]?.message || "Dados inválidos"
        );
      }
      const guild = await updateGuild(
        req.user!.id,
        req.params.id as string,
        parsed.data
      );
      return res
        .status(200)
        .json(ApiResponseFactory.success(guild, "Servidor atualizado"));
    } catch (err) {
      next(err);
    }
  }
);

guildRoutes.delete(
  "/:id",
  authMiddleware,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await deleteGuild(req.user!.id, req.params.id as string);
      return res
        .status(200)
        .json(ApiResponseFactory.success(result, "Servidor removido"));
    } catch (err) {
      next(err);
    }
  }
);

guildRoutes.get(
  "/:id/members",
  authMiddleware,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await listGuildMembers(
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

guildRoutes.patch(
  "/:id/owner",
  authMiddleware,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = transferOwnershipSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new SchemaValidationError(
          parsed.error.issues[0]?.message || "Dados inválidos"
        );
      }
      const result = await transferGuildOwnership(
        req.user!.id,
        req.params.id as string,
        parsed.data
      );
      return res
        .status(200)
        .json(ApiResponseFactory.success(result, "Propriedade transferida"));
    } catch (err) {
      next(err);
    }
  }
);

guildRoutes.patch(
  "/:id/members/:userId",
  authMiddleware,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = updateMemberRoleSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new SchemaValidationError(
          parsed.error.issues[0]?.message || "Dados inválidos"
        );
      }
      const result = await updateGuildMemberRole(
        req.user!.id,
        req.params.id as string,
        req.params.userId as string,
        parsed.data
      );
      return res
        .status(200)
        .json(ApiResponseFactory.success(result, "Papel atualizado"));
    } catch (err) {
      next(err);
    }
  }
);

guildRoutes.delete(
  "/:id/members/:userId",
  authMiddleware,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await removeGuildMember(
        req.user!.id,
        req.params.id as string,
        req.params.userId as string
      );
      return res
        .status(200)
        .json(ApiResponseFactory.success(result, "Membro removido"));
    } catch (err) {
      next(err);
    }
  }
);

guildRoutes.get(
  "/:id/call-participants",
  authMiddleware,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await listGuildCallParticipantsForUser(
        req.params.id as string,
        req.user!.id
      );
      return res
        .status(200)
        .json(ApiResponseFactory.success(result, "Participantes carregados"));
    } catch (err) {
      next(err);
    }
  }
);

guildRoutes.post(
  "/:id/invites",
  authMiddleware,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = createInviteSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new SchemaValidationError(
          parsed.error.issues[0]?.message || "Dados inválidos"
        );
      }
      const invite = await createInvite(
        req.user!.id,
        req.params.id as string,
        parsed.data
      );
      return res
        .status(201)
        .json(ApiResponseFactory.success(invite, "Convite criado", 201));
    } catch (err) {
      next(err);
    }
  }
);
