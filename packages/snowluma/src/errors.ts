export type SnowLumaErrorKind =
  | "network"
  | "http"
  | "invalid-response"
  | "authentication"
  | "totp-required"
  | "consent-required"
  | "password-change-required"
  | "operation-failed";

export class SnowLumaApiError extends Error {
  constructor(
    message: string,
    readonly kind: SnowLumaErrorKind,
    readonly status?: number,
  ) {
    super(message);
    this.name = "SnowLumaApiError";
  }
}
