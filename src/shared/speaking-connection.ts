export type SpeakingConnectionConfig = { mode: "proxy" } | {
  mode: "direct";
  endpoint: string;
  token: string;
  expiresAt: number;
  callId: string;
  voice: string;
};
