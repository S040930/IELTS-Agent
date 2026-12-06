// Compatibility export layer. The shared module is also used by the server-side
// full-recording assessment so both paths apply the same rubric and validation.
export { speakingMockAssessmentRequest, speakingReviewRequest } from "../shared/speaking-review.js";
export type { MockAssessmentContent, SpeakingReviewPart } from "../shared/speaking-review.js";
