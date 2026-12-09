import { mountExamPractice } from "/plugin-assets/shared/exam-mount.mjs";

export function mountPractice(root, options = {}) {
  return mountExamPractice(root, options, "listening");
}
