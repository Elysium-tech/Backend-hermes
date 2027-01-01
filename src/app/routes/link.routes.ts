import { Router, type NextFunction, type Request, type Response } from "express";
import { authMiddleware } from "../middlewares/auth-middleware";
import { ApiResponseFactory } from "../@types/api/response.factory";
import { SchemaValidationError } from "../@types/errors/schema-validation-error";
import {
  getLinkPreview,
  LinkPreviewUpstreamError,
} from "../services/link-preview/link-preview.service";

export const linkRoutes = Router();

linkRoutes.get(
  "/preview",
  authMiddleware,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const rawUrl = typeof req.query.url === "string" ? req.query.url : "";
      if (!rawUrl.trim()) {
        throw new SchemaValidationError("Parâmetro url é obrigatório");
      }
      const preview = await getLinkPreview(rawUrl);
      return res
        .status(200)
        .json(ApiResponseFactory.success(preview, "Preview carregado"));
    } catch (err) {
      if (err instanceof LinkPreviewUpstreamError) {
        return res.status(422).json({
          success: false,
          status: 422,
          message: err.message,
          body: null,
        });
      }
      next(err);
    }
  },
);
