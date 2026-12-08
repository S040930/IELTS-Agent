# 不学雅思英语学习 Demo

## 架构与运行

- React、Vite 和 TypeScript 提供学习页面，Node.js 提供题库、判分、每日计划和导师接口。口语页按需加载，阅读与听力共享机考工作区和插件接口。
- 本机使用 SQLite。Vercel Function 入口为 `api/[...path].ts`，使用 Neon Postgres 和私有 Blob。业务路由由 `server/index.ts` 共享。
- 使用 Node.js 22.13 或更新版本。运行和开发依赖分别精确锁定。安装、启动、测试及实时口语配置见 [README.md](README.md)。

## 长期决策

- 题库共享，个人档案、作答、口语复盘、记忆与模型用量按账号隔离。升级前的共享档案保留在原归属，新账号从空白档案开始。
- 口语模考和单项练习共用 IELTS 口语分档量表。模考由四项等权计算 AI 口语预估分，缺少任何一项的证据时保留现有反馈和转写。
- 口语模考原声按 ≤3.5 MB 分批上传到账号专属临时存储，整场终评后删除；历史只保存转写与评分。临时对象异常遗留默认 24 小时清理，不提供事后回听或重评。
- 目录接口仅下发活动摘要。练习材料、题目和口语题库按需读取，服务端判分并保护未公开的答案、听力原文和音频。
- SQLite 和 Postgres 使用同一套学习证据计算。每日计划按台北自然日生成，以实际小题组为任务单位。用户确认后当天固定。
- 模考试卷与时限在开考和恢复间保持一致。明确放弃和正式交卷只会有一个生效，历史复盘使用已提交的判分结果。
- 本机内容包保留完整题库。云端导入高频和次高频听力题与全部阅读材料，音频逐文件上传到私有 Blob。插件新增或修改后随云端重新部署。

## 文档索引

- [AGENTS.md](AGENTS.md) 贡献者指南、开发命令与验证要求。
- [docs/learning-system.md](docs/learning-system.md) 本机服务、界面偏好、画像、计划与复习。
- [docs/computer-exam.md](docs/computer-exam.md) 考前准备、组卷快照、计时、作答、交卷与复盘。
- [docs/plugins.md](docs/plugins.md) 插件 SDK、能力与生命周期。
- [docs/content-package.md](docs/content-package.md) 题库包结构、校验、导出与组员安装。
- [docs/deploy-vercel.md](docs/deploy-vercel.md) 云端配置、Neon、Blob、题库上传与隔离验收。
- [docs/ai-speaking-and-memory.md](docs/ai-speaking-and-memory.md) AI 口语练习及学习记忆的设计稿。
- [docs/speaking-scoring.md](docs/speaking-scoring.md) 口语评分依据、官方样本对照与预览验收。
- [docs/motion.md](docs/motion.md) 界面动效、无障碍偏好与验证。
- [docs/perf-01-baseline.md](docs/perf-01-baseline.md) 主要交互的性能基线和复测步骤。
- [docs/api-01-implementation.md](docs/api-01-implementation.md) 学习 API 加固的实施记录。
- [docs/api-01-handover.md](docs/api-01-handover.md) 学习 API 加固的交接与验证结果。
- [docs/deployment-acceptance-2026-10-23.md](docs/deployment-acceptance-2026-10-23.md) 云端隔离验收、AI 模型恢复与清理记录。
- [docs/weekly-product-improvements-2026-10-23.md](docs/weekly-product-improvements-2026-10-23.md) 该周体验优化任务和验收标准。
- [docs/pr-review-2026-10-29.md](docs/pr-review-2026-10-29.md) 题库和机考改动的代码审查记录。
- [docs/frontend-design-review-2026-11-26.md](docs/frontend-design-review-2026-11-26.md) 学习页面设计审查与后续事项。
