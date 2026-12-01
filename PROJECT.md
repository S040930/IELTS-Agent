# 不学雅思英语学习 Demo

## 架构与入口

- React、Vite、TypeScript 前端；Node.js 业务服务提供练习、判分、AI 规划与导师。
- 本机运行使用 SQLite；Vercel Function 使用 Neon Postgres、私有 Blob、个人账号与 Cookie 会话认证。
- `api/[...path].ts` 是 Vercel Function 入口，`server/index.ts` 共享业务路由，`server/postgres-store.ts` 是云端学习仓储。
- `plugins/` 保存插件；云端构建将插件打包，新增插件需重新部署。
- 本机启动和云端部署分别见 README 的对应章节。

## 长期决策

- 题库共享，个人学习数据及 AI 用量按账号访问。升级后旧共享档案保留在数据库中，新账号从空白档案开始。
- 题目清单导入 Neon，音频流式上传到私有 Blob；个人作答和目标留在 SQLite 或 Neon 数据库，不进内容包。
- 登录、AI 密钥和 Blob 令牌只由服务器读取；题目 API 移除答案与解析，媒体请求通过登录鉴权代理。
- 所有 npm 依赖精确锁定；运行和开发依赖分开。
- 学习页导航用原生 View Transitions 淡化，机考工作区即时进入。首页仅在服务端确认计划任务完成后播放一次完成反馈，并遵循系统的减少动态效果设置。
- 个性化计划按台北自然日生成单日小题组；任务存储题目 ID，练习范围和关联题组由服务端校验。近 30 天证据优先；当天确认后固定到次日。升级时将无题目范围的旧计划任务标为过期。
- 题库按真实雅思结构标注分段：听力 Part 1–4 各 10 题，阅读 Passage 1–3 合计 40 题。专项练习保留完整题组，组合模拟卷按分段切换对应材料与题目。
- 本机网页和内容包保留完整题库；云端上传只导入高频、次高频听力练习，并隐藏内置示例听力题，确保云端听力列表只展示这两个频率层级。
- 听力、阅读题库共用单列目录，搜索和筛选位于列表上方，练习分段与题型等信息集中显示在题名下。
- 听力练习页按 `groupId` 将题目呈现为完整题组，音频控制保持在作答区上方，题号导航固定在底部；听力原文与逐题解析不随公开题目数据下发，专项练习与错题复习通过 attempt 接口按需加载，完整模考期间不可查看。
- 阅读与听力提交后保留原答题工作区与题号导航，在题目原位标示正确、错误和未作答状态，并折叠展示证据与解析；答案与判分继续来自现有 attempt 提交结果。
- 阅读与听力的原位反馈页仍可打开笔记、调整字号和使用 AI 导师；听力提交后保留原文与逐题解析入口。听力逐题证据可一键在原文中定位答案句，原文按题号高亮并可切换显示、用上一处/下一处浏览；已提交答案保持锁定，计时重置仅在作答期间可用。
- 分段字段由 `content:tag-parts` 从练习描述与题号区间推导，写入 `imported_activities.activity_json`（题库以 JSON blob 存储，无需数据库迁移），再经 `content:export` 产出内容包。完整模考从分段材料随机组合，并明确标注组合模拟卷；规则与接口见 `docs/computer-exam.md`。
- 机考答案与逐题用时继续通过现有草稿 API 写入服务端，并由现有提交接口判分；文章/题干高亮与笔记按 attempt 保存在当前浏览器本地，字号作为浏览器级偏好保存，不发送到服务端或数据库。放弃 attempt 时清除该 attempt 的本地标注。
- 每次完成考前准备并正式开始练习才创建新 attempt；只有本地活动指针可恢复原 attempt。明确退出会将服务端草稿标为 abandoned，避免旧答案和用时复用；意外中断仍可恢复原 attempt。
- 练习与模考共用全屏机考工作区；正式开始前显示说明和听力试音。模考准备不创建 attempt，SQLite 与 Neon 的 `mock_papers` 保存完整试卷快照；开考时固定时长，恢复使用同一卷和截止时间。听力模考按绝对时间顺序单次播放，录音结束后统一检查 2 分钟；练习保留回放与 AI 导师。
- 模考倒计时与音频时间线共用服务端校准时间，避免本机时钟偏差增加考试时间。线上完整交卷验收使用独立临时 Neon 数据库与预览部署。
- `/api/bootstrap` 只下发练习目录摘要（`ActivitySummary`：标题、题数、难度、音频地址等），文章正文与题目由开始/恢复练习、模考准备与开考接口按需返回，避免首屏携带整个题库。服务端当天已有计划方案时不再重算规划输入。
- 界面语言（中文 / English）是浏览器级偏好，保存在 `localStorage` 的 `ielts-locale`，默认中文；切换时同步 `<html lang>`、标题与描述，并重新拉取一次 bootstrap 以刷新服务端生成的文案。学习面文案走轻量字典 `src/i18n/`；机考作答面（`.workspace-content.exam-mode`、`05-exam.css`、`plugins/shared/exam-ui.mjs`）和题库正文固定英文。客户端在每次 API 请求带 `x-ielts-locale`，服务端用它本地化错误消息、方案失败原因、模考可用性与导师回复；AI 计划同时保存 `reason`（中文）和 `reasonEn`（英文），任务展示按当前语言选择。

## 文档索引

- [docs/computer-exam.md](docs/computer-exam.md)：机考界面、准备与交卷流程、组卷快照、计时和音频恢复规则。
- [README.md](README.md)：本机安装、启动与项目入口。
- [docs/deploy-vercel.md](docs/deploy-vercel.md)：Vercel、Neon、Blob、密钥与云端题库初始化。
- [docs/deployment-acceptance-2026-10-23.md](docs/deployment-acceptance-2026-10-23.md)：本轮线上部署、隔离验收、AI 模型恢复和数据清理记录。
- [docs/weekly-product-improvements-2026-10-23.md](docs/weekly-product-improvements-2026-10-23.md)：本周体验优化任务、领取栏和验收标准。
- [docs/perf-01-baseline.md](docs/perf-01-baseline.md)：PERF-01 核心交互基线、瓶颈、修复与复测数据。
- [docs/plugins.md](docs/plugins.md)：插件 SDK 和生命周期。
- [docs/content-package.md](docs/content-package.md)：本机内容包结构和组员安装。
- [docs/learning-system.md](docs/learning-system.md)：画像、计划、复习和本机学习数据。
- [docs/ai-speaking-and-memory.md](docs/ai-speaking-and-memory.md)：AI 口语练习、学习记忆、数据模型与 MVP 设想（待评审）。
