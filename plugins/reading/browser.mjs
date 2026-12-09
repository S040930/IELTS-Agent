import { mountExamPractice } from "/plugin-assets/shared/exam-mount.mjs";

export function mountPractice(root, { activity, draft, result, onAnswer, onSubmit, onCurrentQuestion, skillLabels } = {}) {
  return mountExamPractice(root, { activity, draft, result, onAnswer, onSubmit, onCurrentQuestion, skillLabels }, "reading");
}
