export type Locale = "zh" | "en";
export type MessageKey = keyof typeof import("./messages/zh.js").zh;
export type PluralMessage = { one: string; other: string };
export type Message = string | PluralMessage;
export type MessageParams = Record<string, string | number | undefined>;
