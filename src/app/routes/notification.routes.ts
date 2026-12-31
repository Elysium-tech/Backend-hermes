import { Router, type Request, type Response, type NextFunction } from "express";
import { z } from "zod";
import { authMiddleware } from "../middlewares/auth-middleware";
import { ApiResponseFactory } from "../@types/api/response.factory";
import {
  getVapidConfig,
  removePushSubscription,
  upsertPushSubscription,
} from "../services/notifications/notification.service";

const subscribeSchema = z.object({
  provider: z.enum(["WEB_PUSH", "FCM"]).optional(),
  endpoint: z.string().min(1).max(2048),
  keys: z
    .object({
      p256dh: z.string().min(1),
      auth: z.string().min(1),
    })
    .optional(),
  deviceToken: z.string().min(1).optional(),
  platform: z.string().max(64).optional(),
  userAgent: z.string().max(512).optional(),
});

const unsubscribeSchema = z.object({
  endpoint: z.string().min(1).max(2048),
});

export const notificationRoutes = Router();

notificationRoutes.get(
  "/vapid-public-key",
  (_req: Request, res: Response, next: NextFunction) => {
    try {
      const config = getVapidConfig();
      return res.status(200).json(
        ApiResponseFactory.success(
          {
            enabled: config.enabled,
            publicKey: config.enabled ? config.publicKey : null,
          },
          "Configuração Web Push"
        )
      );
    } catch (err) {
      next(err);
    }
  }
);

notificationRoutes.post(
  "/subscriptions",
  authMiddleware,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = subscribeSchema.parse(req.body);
      const saved = await upsertPushSubscription(req.user!.id, {
        ...parsed,
        userAgent:
          parsed.userAgent ?? req.headers["user-agent"]?.slice(0, 512),
      });
      return res
        .status(201)
        .json(ApiResponseFactory.success(saved, "Inscrição salva"));
    } catch (err) {
      next(err);
    }
  }
);

notificationRoutes.delete(
  "/subscriptions",
  authMiddleware,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = unsubscribeSchema.parse(req.body);
      await removePushSubscription(req.user!.id, parsed.endpoint);
      return res
        .status(200)
        .json(ApiResponseFactory.success(null, "Inscrição removida"));
    } catch (err) {
      next(err);
    }
  }
);
