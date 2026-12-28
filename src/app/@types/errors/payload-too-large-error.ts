import { ApiError } from "../api/api-error";

export class PayloadTooLargeError extends ApiError {
  constructor(message = "Arquivo muito grande") {
    super(message, 413, "PAYLOAD_TOO_LARGE");
  }
}
