export interface CoachQuestion {
  requestId: string;
  conversationId: string;
  activityId: string;
  attemptId: string;
  questionId: string;
  message: string;
}

export function coachMessageId(requestId: string, role: "user" | "assistant"): string {
  return requestId + (role === "user" ? ":0" : ":1");
}
