import type { IncomingMessage } from "node:http";

export type ServerLocale = "zh" | "en";

/** The browser sends its current interface language on every API request. */
export function requestLocale(req: IncomingMessage): ServerLocale {
  const value = req.headers["x-ielts-locale"];
  return (Array.isArray(value) ? value[0] : value) === "en" ? "en" : "zh";
}

/**
 * English renderings of user-visible server messages. The Chinese string stays
 * the canonical value in HttpError/StoreError so existing call sites, logs and
 * tests keep working; only the response body is localized.
 */
const english: Record<string, string> = {
  // Auth
  "请在当前网站操作。": "Please use this site to continue.",
  "会话已变更，请重新打开学习空间。": "Your session changed. Reopen the learning workspace.",
  "请使用 JSON 提交账号。": "Account requests must use JSON.",
  "用户名需为 3–32 位英文字母、数字、点、下划线或连字符，并以字母或数字开头。": "Usernames must be 3–32 letters, numbers, dots, underscores or hyphens, and start with a letter or number.",
  "请输入有效的邮箱地址。": "Enter a valid email address.",
  "请输入有效的用户名或邮箱。": "Enter a valid username or email.",
  "密码至少 12 个字符，且最多 256 字节。": "Passwords need at least 12 characters and at most 256 bytes.",
  "请输入有效密码。": "Enter a valid password.",
  "尝试次数较多，请稍后再试。": "Too many attempts. Try again later.",
  "用户名或邮箱已注册。": "That username or email is already registered.",
  "账号或密码不正确。": "Incorrect account or password.",
  "找不到该账号接口。": "Account endpoint not found.",
  "请先登录再继续学习。": "Sign in to continue.",

  // Request handling
  "提交的内容过大，请缩小文件后重试。": "The upload is too large. Reduce its size and try again.",
  "请求内容不是有效 JSON。": "The request body is not valid JSON.",
  "服务暂时不可用，请稍后重试。": "The service is temporarily unavailable. Please try again later.",
  "答案格式无效。": "The answer format is invalid.",
  "答案包含无效题目或过长文字。": "An answer refers to an invalid question or is too long.",
  "逐题用时格式无效。": "The per-question timing format is invalid.",
  "逐题用时包含无效题目或时长。": "Per-question timing refers to an invalid question or duration.",
  "学习服务尚未完成配置。": "The learning service isn't configured yet.",
  "音频服务尚未完成配置。": "The audio service isn't configured yet.",
  "找不到此 API。": "API not found.",
  "网页构建文件不存在，请先运行 npm run build。": "Web build files are missing. Run npm run build first.",
  "页面路径无效。": "Invalid page path.",
  "网页构建文件不存在。": "Web build files are missing.",
  "共享模块不存在。": "Shared module not found.",
  "插件浏览器入口不存在。": "Plugin browser entry not found.",
  "音频文件不存在。": "Audio file not found.",

  // Profile, plans and proposals
  "目标分数请输入 1–9 分，支持 0.5 分为单位。": "Target scores must be between 1 and 9 in 0.5 bands.",
  "每日学习时间请设为 15–180 分钟。": "Daily study time must be 15–180 minutes.",
  "请选择有效的考试日期。": "Choose a valid exam date.",
  "这份学习方案已更新，请查看最新建议。": "This study plan changed. View the latest suggestion.",
  "这份方案不属于今天，请重新加载查看今日计划。": "This proposal isn't for today. Reload to view today's plan.",
  "这份方案已经处理或已失效。": "This proposal was already handled or has expired.",
  "请提供要更新的计划状态。": "Provide the plan state to update.",
  "计划任务不存在。": "Plan task not found.",
  "这项计划已更新或不属于今天，请刷新后再试。": "This task changed or isn't for today. Refresh and try again.",
  "这项计划没有可练习的题目，请刷新计划或从题库自主练习。": "This task has no practice questions. Refresh the plan or practise from the library.",
  "所选题目与计划任务不匹配。": "The selected questions don't match the plan task.",
  "方案没有可执行的任务，请重新规划。": "The proposal has no executable tasks. Please replan.",
  "方案日期已失效，请重新规划。": "The proposal date has expired. Please replan.",
  "方案超出了当前每日学习时间，请重新规划。": "The proposal exceeds the current daily study time. Please replan.",
  "方案与保留任务重复安排了题目，请重新规划。": "The proposal repeats questions from kept tasks. Please replan.",
  "当前题库没有可安排的小题组或到期错题。": "There are no question sets or due mistakes available to plan.",
  "AI 生成的计划没有通过检查，请重试。": "The AI plan didn't pass validation. Please try again.",
  "AI 暂时没有给出计划建议，请稍后重试。": "AI has no plan suggestion right now. Please try again later.",
  "AI 返回的任务缺少英文安排理由。": "An AI task is missing its English reason.",
  "目标已保存，但学习空间暂时刷新失败。请重新加载核对状态。": "Goals were saved, but the learning workspace couldn't refresh. Reload to check the state.",
  "方案处理结果已保存，但学习空间暂时刷新失败。请重新加载核对状态。": "The proposal result was saved, but the learning workspace couldn't refresh. Reload to check the state.",
  "任务状态已保存，但学习空间暂时刷新失败。请重新加载核对状态。": "The task state was saved, but the learning workspace couldn't refresh. Reload to check the state.",
  "删除练习记录已保存，但学习空间暂时刷新失败。请重新加载核对状态。": "The practice record was deleted, but the learning workspace couldn't refresh. Reload to check the state.",

  // Practice attempts
  "练习模式无效。": "Invalid practice mode.",
  "找不到这份练习，请返回首页刷新列表。": "This practice could not be found. Return home and refresh the library.",
  "完整模考请从考前准备页面开考。": "Start full mock tests from the test preparation screen.",
  "整套模考请从完整模考页面进入。": "Enter full mock tests from the mock test page.",
  "所选题目范围无效。": "The selected question range is invalid.",
  "练习模式与今日计划不匹配。": "The practice mode doesn't match today's plan.",
  "当前没有可以复习的题目。": "There are no questions due for review.",
  "错题复习只能选择已经到期的题目。": "Mistake review can only include questions that are due.",
  "练习记录不存在。": "Practice record not found.",
  "这份练习已结束或找不到记录。": "This practice has ended or the record could not be found.",
  "这份练习已提交或已结束。": "This practice was already submitted or has ended.",
  "提交后才能查看听力原文和解析。": "Submit to view the listening transcript and explanations.",
  "这份练习没有听力原文。": "This practice has no listening transcript.",
  "这份练习没有听力解析。": "This practice has no listening explanations.",
  "作答包含不属于本次练习的题目。": "The answers include questions outside this practice.",
  "草稿保存版本无效。": "The draft revision is invalid.",
  "完整模考期间先独立作答，提交后可以和导师一起复盘。": "Work independently during the full mock test; you can review with the tutor after submitting.",
  "这道题不属于本次练习。": "This question isn't part of this practice.",
  "找不到这道题。": "This question could not be found.",
  "这项练习暂时无法评分，请稍后再试。": "This practice can't be marked right now. Please try again later.",
  "只能确认这次错题关联的能力原因。": "You can only confirm a skill cause for a missed question in this attempt.",
  "此练习操作不受支持。": "This practice action isn't supported.",
  "学习档案尚未初始化。": "The learning profile isn't initialized.",

  // Mock tests
  "请选择听力或阅读模考。": "Choose a listening or reading mock test.",
  "缺少可组合为 40 题的完整机考材料。": "There aren't enough complete computer-test materials to assemble 40 questions.",
  "找不到已准备的试卷，请重新进入考前准备。": "The prepared paper could not be found. Return to test preparation.",
  "音频预检未完成。": "The audio precheck isn't complete.",
  "请先完成四段录音的音频预检。": "Complete the audio precheck for all four recordings first.",

  // Speaking
  "找不到这次口语通话。": "This speaking call could not be found.",
  "口语响应编号无效。": "The speaking response ID is invalid.",
  "口语复盘格式无效。": "The speaking review format is invalid.",
  "找不到这次口语练习。": "This speaking session could not be found.",
  "实时口语尚未配置 DASHSCOPE_API_KEY。": "Live speaking is missing DASHSCOPE_API_KEY.",
  "请将 IELTS_REALTIME_HOST 设置为百炼控制台的业务空间域名。": "Set IELTS_REALTIME_HOST to the workspace domain from the Bailian console.",
  "需要 SDP 会话描述。": "An SDP session description is required.",
  "会话描述过长。": "The session description is too long.",
  "音频会话描述无效。": "The audio session description is invalid.",
  "百炼鉴权失败，请核对业务空间、地域、密钥和模型权限。": "Bailian authentication failed. Check the workspace, region, key and model access.",
  "百炼实时服务繁忙，请稍后再试。": "Bailian's real-time service is busy. Try again later.",
  "百炼未能建立通话，请检查模型是否已开通。": "Bailian couldn't start the call. Check that the model is enabled.",
  "百炼返回的音频会话描述无效。": "Bailian returned an invalid audio session description.",
  "连接百炼超时或网络不可用，请重试。": "Connecting to Bailian timed out or the network is unavailable. Try again.",
  "提交的评分原声过大，请缩短作答后重试。": "The speaking audio upload is too large. Shorten the answers and try again.",
  "评分请求为空。": "The assessment request is empty.",
  "口语终评需要 multipart 表单。": "The speaking assessment requires a multipart form.",
  "口语终评表单无法解析。": "The speaking assessment form could not be parsed.",
  "评分音频没有对应的作答编号。": "An audio file has no matching answer ID.",
  "评分需要至少一段作答原声。": "The assessment needs at least one answer recording.",
  "口语终评清单无效。": "The speaking assessment manifest is invalid.",
  "口语终评清单不是有效 JSON。": "The speaking assessment manifest is not valid JSON.",
  "口语终评超时，请重试。": "The speaking assessment timed out. Try again.",
  "连接百炼终评服务失败，请重试。": "Connecting to the Bailian assessment service failed. Try again.",
  "百炼评分服务繁忙，请稍后再试。": "The Bailian assessment service is busy. Try again later.",
  "百炼评分服务暂时不可用，请稍后重试。": "The Bailian assessment service is temporarily unavailable. Try again later.",
  "读取口语终评结果失败，请重试。": "Reading the speaking assessment failed. Try again.",
  "评分服务返回了空响应。": "The assessment service returned an empty response.",
  "评分服务未返回可用的终评结果。": "The assessment service did not return a usable result.",
  "口语上传场次编号无效。": "The speaking upload exam ID is invalid.",
  "口语上传批次编号无效。": "The speaking upload batch index is invalid.",
  "口语上传批次数量无效。": "The speaking upload batch count is invalid.",
  "作答原声编号无效。": "The answer recording IDs are invalid.",
  "作答原声编号无效或重复。": "An answer recording ID is invalid or duplicated.",
  "上传的音频与片段编号不一致。": "The uploaded audio does not match the answer IDs.",
  "本批作答原声超过大小上限。": "This upload batch exceeds the size limit.",
  "本场作答原声超过大小上限。": "The answer recordings exceed the exam size limit.",
  "提交的作答原声过大，请缩小题量后重试。": "The uploaded answer recordings are too large. Shorten the test and try again.",
  "临时录音存储失败，请重试。": "Temporary recording storage failed. Try again.",
  "临时录音状态保存失败，请重试。": "The temporary recording state could not be saved. Try again.",
  "这场考试正在终评或已完成，暂时不能上传。": "This test is being assessed or is already complete, so it cannot accept more audio.",
  "这场考试的终评仍在进行，请稍后重试。": "This test is still being assessed. Try again shortly.",
  "这场考试提交了不同的评分清单，请重新开始。": "A different assessment manifest was already submitted for this test. Start again.",
  "作答原声尚未完整上传，请重新上传。": "The answer recordings are not fully uploaded. Upload them again.",
  "作答原声编号重复，请重新上传。": "An answer recording ID is duplicated. Upload the audio again.",
  "上传的作答原声已损坏，请重新上传。": "The uploaded answer recordings are damaged. Upload them again.",
  "口语上传场次已过期，请重新开始。": "The speaking upload session has expired. Start again.",
  "临时录音空间已满，请稍后重试。": "Temporary recording storage is full. Try again later.",
  "临时录音服务繁忙，请稍后重试。": "Temporary recording storage is busy. Try again later.",
  "口语上传需要 multipart 表单。": "Speaking uploads require a multipart form.",
  "口语上传表单无法解析。": "The speaking upload form could not be parsed.",
  "口语上传请求为空。": "The speaking upload request is empty.",
  "临时音频路径无效。": "The temporary audio path is invalid.",
  "学习导师暂时无法回复，请稍后重试。": "The study tutor can't reply right now. Please try again later.",
  "导师请求编号无效。": "The tutor request ID is invalid.",
  "找不到当前练习或问题内容为空。": "The current practice could not be found or the question is empty.",
  "完整模考结束前，导师侧栏会暂停对话。提交后可以一起复盘。": "The tutor drawer pauses during the full mock test. Review together after submitting.",
  "找不到这次练习记录。": "This practice record could not be found.",
  "这次练习与当前材料不匹配。": "This practice doesn't match the current material.",
  "完整模考提交后才能和导师复盘。": "Submit the full mock test before reviewing with the tutor.",
  "这道题不在本次模考提交记录中。": "This question isn't in this mock test submission.",
  "找不到当前题目。": "The current question could not be found.",
  "这道题不属于这次已提交的练习。": "This question isn't part of this submitted practice.",
  "conversationId 无效。": "Invalid conversationId.",

  // Memory
  "无法签发口语临时凭据，请检查百炼权限或稍后重试。": "Could not issue a temporary speaking credential. Check Bailian permissions or retry later.",
  "百炼返回的临时凭据无效，请重试。": "Bailian returned an invalid temporary credential. Please retry.",
  "学习记忆已达 100 条，请先删除不再需要的记忆。": "You've reached the 100-memory limit. Delete a memory you no longer need first.",
  "学习记忆内容或适用科目无效。": "The memory content or subject is invalid.",
  "找不到这条学习记忆。": "This memory could not be found.",
  "自动保存设置无效。": "The auto-save setting is invalid.",

  // Avatar
  "找不到头像。": "Avatar not found.",
  "不支持此头像上传格式。": "This avatar upload format isn't supported.",
  "请选择有效的头像图片。": "Choose a valid avatar image.",
  "头像图片过大。": "The avatar image is too large.",
  "无法读取头像图片，请重新选择。": "This avatar image couldn't be read. Choose another one.",
  "此头像操作不受支持。": "This avatar action isn't supported.",
};

const patterns: Array<[RegExp, (match: RegExpMatchArray) => string]> = [
  [/^请求字段「(.+)」无效。$/, (match) => `The request field "${match[1]}" is invalid.`],
  [/^AI 服务返回 (\d+)(?:：(.+))?$/, (match) => `The AI service returned ${match[1]}${match[2] ? `: ${match[2]}` : ""}.`],
  [/^缺少作答 (.+) 的音频。$/, (match) => `Answer ${match[1]} is missing its audio.`],
  [/^作答 (.+) 标记为无音频，但提交了音频文件。$/, (match) => `Answer ${match[1]} is marked without audio but an audio file was submitted.`],
  [/^作答 (.+) 的音频大小无效。$/, (match) => `The audio size for answer ${match[1]} is invalid.`],
  [/^作答 (.+) 的音频格式无效。$/, (match) => `The audio format for answer ${match[1]} is invalid.`],
  [/^作答 (.+) 不是有效的 MP3 音频。$/, (match) => `Answer ${match[1]} is not a valid MP3 recording.`],
];

/**
 * Returns the English rendering, or `undefined` when the message is unknown so
 * callers can choose a status-appropriate fallback. Chinese returns the message
 * itself; existing Chinese call sites and tests are unchanged.
 */
export function translateServerMessage(message: string, locale: ServerLocale): string | undefined {
  if (locale === "zh") return message;
  const exact = english[message];
  if (exact) return exact;
  for (const [pattern, build] of patterns) {
    const match = message.match(pattern);
    if (match) return build(match);
  }
  return undefined;
}
