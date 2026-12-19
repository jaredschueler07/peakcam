import { createHash, randomBytes } from "node:crypto";

export const isManageToken = (token: string) => /^m_[a-f0-9]{64}$/.test(token);
export const isConfirmationToken = (token: string) => /^c_[a-f0-9]{64}$/.test(token);
// Unprefixed tokens were shared before migration 040. They are now feed-only.
export const isFeedToken = (token: string) => /^(?:f_)?[a-f0-9]{64}$/.test(token);
export const issueToken = (scope: "c" | "f") => scope + "_" + randomBytes(32).toString("hex");
export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
