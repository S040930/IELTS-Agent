# 不学雅思英语学习 Demo

英语听力与阅读学习工作台，支持 AI 每日小题组计划、逐题计时、错题复习、能力画像和 AI 导师。项目可本机运行，也可部署到 Vercel。注册后，每个账号拥有自己的学习档案。

## 本机运行

- Node.js 22.13 或更新版本；macOS、Windows 或 Linux。
- `npm ci` 后运行 `npm run dev`。
- 浏览器打开 http://127.0.0.1:5173。注册时填写用户名、邮箱和密码，登录时可输入用户名或邮箱。账号和模型用量保存在 `.data/accounts.sqlite`，学习记录保存在 `.data/users/`。
- 如需启用文本 AI，请在 `.env` 中设置 `IELTS_AI_BASE_URL=https://api.deepseek.com`、`IELTS_AI_MODEL=deepseek-flash` 和 `IELTS_AI_API_KEY`。

注册时会校验邮箱格式，已有个人账号继续使用原来的登录方式。旧版 `.data/learning.sqlite` 的共享档案不会被自动归入新账号。

本机数据不会自动上传到云端。题库内容包和安装说明见 [docs/content-package.md](docs/content-package.md)。

## AI 用量与费用

登录后打开「设置 → AI 用量与费用」，分开查看当前账号的文本和语音用量。费用使用供应商返回的 tokens 按官方人民币单价计算。免费额度、折扣、套餐和单独计费项目以供应商账单为准。

- 每日计划和 AI 导师读取 DeepSeek 响应的输入、输出和缓存用量。官方 DeepSeek V4.1 Flash 按响应中的创建时间选择费率，时间字段缺失时使用服务器发起请求的时间。北京时间周一至周五（法定节假日除外）09:00–12:00、14:00–18:00 为高峰，其余时间为空闲。节假日表覆盖该费率生效后的 2026 年和 2027 年；后续年份需按公布的日历更新，遇到无法确定节假日的峰时窗口只记录 tokens。[DeepSeek 官方定价](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/)
- 实时口语读取百炼 WebRTC `response.done` 的音频输入、音频输出和文本用量。模考结束后的整场原声终评读取非实时 Omni 响应的 `prompt_tokens`、`completion_tokens`、`prompt_tokens_details.audio_tokens` 与 `cached_tokens`。两者都按对应地域费率归入语音费用；同一 `requestId` 的终评重试不重复记账。浏览器转报实时事件，连接中断时可能漏记。[百炼官方定价](https://help.aliyun.com/zh/model-studio/qwen3-8-omni-flash-realtime)
- 已有历史 tokens 继续保留。旧美元金额、缺少必要用量字段或适用费率的记录均不计入人民币累计金额。

## Vercel 云端部署

需要 Vercel、Neon Postgres、Vercel Blob 和兼容的 AI 服务账号。新注册账号从默认设置和空白历史开始。

部署、环境变量、数据库初始化和私有音频上传步骤见 [docs/deploy-vercel.md](docs/deploy-vercel.md)。Vercel 函数中添加新插件后需重新部署。

## 项目文档

- [PROJECT.md](PROJECT.md)：架构、入口、设置和文档索引。
- [docs/deploy-vercel.md](docs/deploy-vercel.md)：云端部署、鉴权、内容上传及限制。
- [docs/plugins.md](docs/plugins.md)：插件 SDK 和生命周期。
- [docs/content-package.md](docs/content-package.md)：题库包结构和本机安装。
- [docs/learning-system.md](docs/learning-system.md)：画像、计划、复习和本机数据。

## 客户端录音预加载

听力准备页完整下载本次练习或模考的录音并显示进度，完成后才允许开始。之后播放、回放和切段使用本地 Blob；同一页面内重开录音可复用缓存，不再重复经过媒体代理。单文件上限 64 MiB，页面缓存上限 128 MiB，退出账号时清空；刷新需要重新下载。首次下载仍会使用服务端带宽，答案同步、交卷与 AI 服务仍需联网。详见 [机考流程](docs/computer-exam.md)。

## 实时口语练习

在「口语练习」选择分段和话题，点「播放口语演示」可观看完整示例。九个话题均附本地双人配音、动态字幕和示例复盘，可暂停、重播或静音。演示无需百炼密钥或麦克风，结果仅在本次页面展示。

在「完整模考」可启动三段口语模考。考前先播放本地试音并检查麦克风。同一位 AI 考官通过一通 WebRTC 通话主持三段，Part 1 和 Part 3 只听题、不显示实时字幕，Part 2 只显示题卡且不加倒计时。正式作答的原声由同源 `AudioWorklet` 按轮采集，并在 Worker 内实时编码为 22.05 kHz、32 kbps 单声道 MP3；原始 PCM 编码后立即释放。考官结束语播完、最多等待 4 秒末段转写后，页面按 Part/作答顺序把不超过 3.5 MB 的批次上传到 `/api/speaking/mock/uploads`；全部批次完成后以 JSON 清单调用 `/api/speaking/mock/assessment`，由非实时 `qwen3.8-omni-flash` 完整回听三个 Part，生成四项评分、口语预估分、分 Part 点评及分段转写，并保存为当前账号的一条复盘。临时录音存入账号专属私有临时存储，评分成功或放弃后删除，不写入历史；异常遗留默认 24 小时内清理。上传失败只重传未成功批次；终评失败可只重试终评或保存转写；历史保存失败只重送 JSON。单项练习保持原有实时评分流程。

当季题库由登录后的 `/api/speaking/topics` 按需读取。更新 `server/content/speaking-bank.ts` 及其分段数据可切换考季。Part 2 题卡写有三条提示和一条完整的结尾说明；Part 3 与同一张题卡共用记录，每张题卡提供两组各三道递进讨论题。

本机在项目根目录的 `.env` 设置以下配置（模型和音色可选）。Vercel 使用同名的服务端环境变量，修改后重新部署。口语和文字 AI 导师分别配置。

```dotenv
DASHSCOPE_API_KEY=你的百炼密钥
# 本机可用北京地域；Vercel 部署必须使用新加坡地域：
IELTS_REALTIME_HOST=你的业务空间ID.ap-southeast-1.maas.aliyuncs.com
IELTS_SPEAKING_MODEL=qwen3.8-omni-flash-realtime
IELTS_SPEAKING_VOICE=Tina
# 可选：由浏览器使用短期凭据直接交换 SDP；默认 proxy
IELTS_SPEAKING_CONNECTION=direct
# 可选：考后整场原声终评
IELTS_SPEAKING_ASSESSMENT_MODEL=qwen3.8-omni-flash
IELTS_SPEAKING_REASONING_EFFORT=medium
```

`IELTS_SPEAKING_MODEL` 可覆盖实时模型，留空使用 `qwen3.8-omni-flash-realtime`；`IELTS_SPEAKING_VOICE` 可切换音色，留空使用 `Tina`，可选音色以百炼控制台的模型页为准。`IELTS_SPEAKING_ASSESSMENT_MODEL` 与 `IELTS_SPEAKING_REASONING_EFFORT` 分别覆盖终评模型和思考强度，默认 `qwen3.8-omni-flash` / `medium`；思考强度只接受 `none`、`low`、`medium`、`high`、`xhigh`，其他值回退到 `medium`。终评请求体上限 4 MB，服务端 120 秒、浏览器 140 秒超时，Vercel 函数 `maxDuration` 为 180 秒。从百炼控制台复制与密钥同地域的业务空间域名，并开通对应模型。Vercel Function 出口无法连接百炼北京实时 NLB（`cn-beijing.maas.aliyuncs.com` 在 hkg1/sin1/hnd1 均连接超时），云端部署请使用 `ap-southeast-1` 业务空间；本机不受影响。通过 HTTPS 或本机 localhost / 127.0.0.1 打开网页并允许麦克风。后端为浏览器转发 SDP 握手，浏览器与模型直接交换音频。历史复盘仅由当前账号访问，应用只保存文字。WebRTC 媒体走 UDP；如果浏览器安装了拦截 WebRTC 的扩展、开启了代理/VPN，或网络禁止 UDP，SDP 交换仍会成功，但 ICE 连通性检查会失败。请关闭相关扩展或代理后重试。

`IELTS_SPEAKING_CONNECTION=direct` 启用临时 Key 直连：已登录客户端向 `POST /api/speaking/connection` 申请凭据，后端调用当前业务空间的 `/api/v1/tokens?expire_in_seconds=60`，客户端随后向 Qwen 直接发送 SDP。长期 Key 仅留在服务器；临时 Key 只用于当前握手，不写入缓存或日志。每账号每 15 分钟最多申请 20 次，限流保存在数据库中；直连会话仍绑定账号并上报用量。未设置或设为 `proxy` 时沿用服务端 SDP 代理。新前端遇到旧后端的 404 会使用代理；已经开始的直连失败不会自动重复创建会话。

临时 Key 继承签发 Key 的全部权限，因此启用前应使用已限制到所需模型的独立 Key。直连需要提供商端点允许浏览器跨域请求；若部署网络不支持，可设置 `proxy`。两种方式下实时音频均直接在浏览器和 Qwen 之间传输，改变 SDP 握手方式不会解决 UDP/ICE 网络限制，也不会减少原本就未经过应用服务器的实时音频流量。临时凭据的协议、取消、鉴权和限流已通过模拟服务测试；当前环境未配置真实百炼凭据，仍需在实际部署来源验证 CORS 和通话。[官方临时 Key 文档](https://help.aliyun.com/zh/model-studio/generate-temporary-api-key)。

接入协议和地域域名见[百炼 WebRTC 接入文档](https://help.aliyun.com/zh/model-studio/omni-realtime-webrtc-access)。

## 个性化学习记忆

进入「设置 → 学习记忆」记录偏好的讲解方式、练习策略和适用科目，也可以编辑、停用、删除。记忆按登录账号隔离，本机保存在该账号的 SQLite，云端保存在 Neon。

新完成的口语练习默认自动保存一条带话题和会话来源的改进建议，标为“待验证”。可关闭当前账号的「自动保存口语建议」，关闭后仍保存练习记录，已有记忆可单独停用或删除。仅切换启用状态会保留原来源；修改内容或科目后标为用户确认。每个账号最多 100 条记忆（含停用项），满额后拒绝新增手动记忆并跳过自动建议，口语记录仍会保存；删除可释放名额。

每次导师回复、口语反馈、每日规划生成时最多选取六条相关的启用记忆，优先用户偏好、同话题与近期记录。口语考官保持标准流程，不读取记忆；启动时读取反馈所需记忆最多等待两秒，读取失败则以空记忆继续通话。每日规划继续遵守时间预算与已确认计划规则，记忆用于之后的规划生成。演示使用本地样例。

接口包括 GET/POST /api/memory、PUT/DELETE /api/memory/:id 和 GET /api/speaking/context。创建或修改提交 content（最多 800 字符）、scope（all/reading/listening/speaking）、active。GET /api/memory 返回 memories 和 autoSave；PUT /api/memory-settings 提交 enabled 布尔值修改自动保存。记忆列表按更新时间倒序独立加载，失败后可重试。

### PostgreSQL 集成验证

`test/memory-postgres.test.ts` 在临时 PostgreSQL 数据库中创建独立随机 schema，验证记忆迁移与事务，以及跨连接的交卷、放弃、导师保存重试。结束后删除测试 schema。提供可创建 schema 的临时测试库即可运行以下命令。

```sh
npm install --prefix /tmp/ielts-pg-test pg@8.16.3 --no-audit --no-fund
IELTS_TEST_POSTGRES_URL='postgresql://user:YOUR_PASSWORD@localhost:5432/test_db' \
IELTS_TEST_PG_DRIVER=/tmp/ielts-pg-test/node_modules/pg/esm/index.mjs \
node --import tsx --test test/memory-postgres.test.ts
```

已在本机 PostgreSQL 17 验证上述链路；Neon 环境仍需使用临时分支的连接串运行此测试，并验证部署使用的 Neon 驱动连接。不要对生产库运行测试。

## 界面语言

「设置 → 界面 → 语言」可在中文和 English 之间切换，默认为中文；选择保存在当前浏览器，刷新后保持。切换会同步页面语言标记并重新加载服务端生成的文案。题库正文、听力音频与机考作答面（`exam-mode`、`plugins/shared/exam-ui.mjs`）始终保持英文，不参与切换。
