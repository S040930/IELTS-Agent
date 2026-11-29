export interface Account {
  id: string;
  /** The account's display name. Older email registrations used the email as their name. */
  username: string;
  email?: string;
  avatarVersion?: string;
}

export const accountAvatarPath = "/api/account/avatar";
export const maxAvatarBytes = 96 * 1024;

export interface AuthSession {
  account: Account | null;
}

export interface ModelUsage {
  category: "text" | "voice";
  model: string;
  responses: number;
  inputTokens: number;
  outputTokens: number;
  estimatedUsd: number | null;
  missingUsage: number;
  missingPrice: number;
}

export interface UsageSummary {
  models: ModelUsage[];
  voiceCallsWithoutUsage: number;
}
