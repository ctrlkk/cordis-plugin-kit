export type BilibiliAuthorization =
  | { status: "idle" | "generating" | "scanned" | "authorized" | "expired" }
  | { status: "waiting"; qr_url: string }
  | { status: "failed"; error: string };

export interface BilibiliSnapshot {
  has_sessdata: boolean;
  authorization: BilibiliAuthorization;
}
