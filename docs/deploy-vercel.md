# Vercel 云端部署

云端使用 Vite 静态前端、Node.js Function、Neon Postgres 和私有 Vercel Blob。新用户填写用户名、邮箱和密码注册，登录时可用用户名或邮箱。已有个人账号继续使用原来的登录方式。题库供所有登录账号使用。

## 需要准备

- Node.js 22.13 或更新版本。
- Vercel 项目及 CLI；本文使用固定版本 `npx --yes vercel@65.1.0`。
- 一个 Neon Postgres 数据库，并取得 `DATABASE_URL`。
- 一个私有 Vercel Blob Store，取得 `BLOB_READ_WRITE_TOKEN`。
- AI 服务兼容现有 OpenAI 风格 Chat Completions API。

## 创建云端服务

1. 在 Vercel 控制台导入此目录为项目；也可在项目根目录运行 `npx --yes vercel@65.1.0 link`。构建命令为 `npm run build`，输出目录为 `dist`。
2. 通过 Vercel Marketplace 将 Neon 与项目连接。连接后确认 `DATABASE_URL` 已添加到 Preview 和 Production 环境。
3. 在 Vercel Storage 创建 Blob Store，并把 `BLOB_READ_WRITE_TOKEN` 加到项目环境变量。题库音频以私有对象保存，仅由登录后的媒体代理读取。
4. 添加以下服务端环境变量，勿添加 `VITE_` 前缀：

   | 环境变量 | 用途 |
   |---|---|
   | `DATABASE_URL` | Neon Postgres 连接字符串 |
   | `BLOB_READ_WRITE_TOKEN` | 私有 Blob 读写令牌 |
   | `IELTS_AI_BASE_URL` | DeepSeek 官方 API 根地址 `https://api.deepseek.com` |
   | `IELTS_AI_MODEL` | 规划与导师使用的模型 `deepseek-flash` |
   | `IELTS_AI_API_KEY` | DeepSeek API 密钥 |
   | `DASHSCOPE_API_KEY` | 百炼实时口语与考后终评密钥，可选 |
   | `IELTS_REALTIME_HOST` | 百炼北京或新加坡业务空间域名，可选 |
   | `IELTS_SPEAKING_CONNECTION` | `direct` 下发 60 秒临时 Key 供客户端交换 SDP；默认 `proxy` |
   | `IELTS_SPEAKING_ASSESSMENT_MODEL` | 考后整场原声终评模型，可选，默认 `qwen3.8-omni-flash` |
   | `IELTS_SPEAKING_REASONING_EFFORT` | 终评思考强度，可选，默认 `medium`；支持 `none`/`low`/`medium`/`high`/`xhigh` |
   | `SPEAKING_TEMP_TTL_HOURS` | 口语临时录音保留小时数，可选，默认 24 |
   | `CRON_SECRET` | Vercel Cron 调用 `/api/maintenance/speaking-temp` 的 Bearer 令牌，必须设置 |

   所有变量只由 Node Function 读取。两个模型的人民币费率规则见 [AI 用量与费用](../README.md#ai-用量与费用)。旧版美元费率变量无需配置。

5. 本地完成 Vercel 项目关联后，按需把可读取的项目环境变量下载到未跟踪的文件，避免覆盖已有本机 AI 配置：

   ```sh
   npx --yes vercel@65.1.0 env pull .env.cloud.local --environment=production
   ```

   Vercel 的 sensitive 变量不可回读，拉取结果中的 `[SENSITIVE]` 不能用于连接数据库。数据库初始化与题库上传需通过进程环境，或未跟踪的 `.env.local`，提供有效的 `DATABASE_URL` 与 `BLOB_READ_WRITE_TOKEN`。已有云端题库且内容未变时无需重新上传音频。随后初始化并部署：

   ```sh
   npm ci
   npm run cloud:migrate
   npm run content:upload-cloud
   npx --yes vercel@65.1.0 deploy --prod
   ```

## 数据库与内容初始化

`npm run cloud:migrate` 优先使用进程环境，其次读取 `.env.local`、`.env`，以 `DATABASE_URL` 迁移题库、账号、会话、用量和学习数据结构。迁移在事务中执行，可重复运行。旧共享档案留在旧归属下，旧会话失效。请使用独立 Neon Preview 数据库验收，再协调应用版本和数据库迁移同步上线。旧版应用依赖原有主键结构，回滚时需切回升级前的数据库分支。

`npm run content:upload-cloud` 从 `.data/content/activities.json` 读取题目清单，校验活动结构、ID 唯一性和全部音频引用，然后逐个流式上传 `.data/media/` 中被引用的音频到私有 Blob，最后幂等写入 Neon 活动清单。它不读取 SQLite，不上传草稿、作答、计划或导师对话。若使用自定义位置，可设置 `IELTS_CONTENT_CATALOG` 与 `IELTS_MEDIA_DIR`。

云端上传脚本从完整本机清单中过滤非高频及未标频听力练习，云端运行时也隐藏插件自带的示例听力题；本机网页与内容包仍保留全部内容。云端当前将上传 98 个高频/次高频听力音频，共约 822 MB；最大单文件约 13 MB，在 Hobby Blob 的 1 GB 存储额度内留有约 178 MB 空间。命令逐文件流式上传并计算 SHA-256，预计额外内存低于 512 MB、CPU 不超过一个核心；100 Mbps 上行的纯传输下限约 66 秒，实际通常需 2–5 分钟，较慢网络会更久。数据库迁移通常在数秒内完成。中途失败后重新运行会覆盖相同 Blob 路径并再次 upsert 清单。

口语临时录音写入 `speaking-temp/` 前缀，每场通常 2–5 MB、2–4 个批次对象；终评成功或主动放弃即删除，异常遗留默认 24 小时。以剩余约 178 MB 计算，可容纳数十场同时存在的临时录音；每账号活跃音频上限 12 MB、全局 120 MB，超限分别返回 429/503。每场约 2–4 次 Blob put/get 加一次 list/del，上线前在 Vercel 控制台核对 Hobby 的存储与操作额度。

## 运行行为与限制

- 首次注册后，个人档案从默认目标开始。用户完成设置后，AI 按台北自然日生成当天的任务。
- 学习 API、题目、插件入口与音频媒体代理均要求有效的 HttpOnly、Secure、SameSite Cookie。会话有效期为七天，退出时服务器撤销该会话。登录与注册按来源地址限流。
- 媒体接口代理 Blob 响应并保留 Range 请求，音频不会暴露 Blob URL 或令牌。听力准备页通过此接口完整下载所选录音；本次页面后续播放使用本地 Blob，首次下载仍占用媒体代理带宽，刷新会重新下载。
- 口语 `direct` 模式只向已登录账号签发临时 Key，每账号每 15 分钟最多 20 次。应使用权限受限的独立百炼 Key；临时 Key 继承其权限。上线前在实际域名验证 `/api/speaking/connection` 的 no-store 响应、Qwen CORS、WebRTC 通话与账号用量。失败可切换 `proxy`，两种方式的音频均直连 Qwen。
- Node Function 对每次请求创建 Neon 客户端；AI 计划任务使用 Vercel `waitUntil`，前端轮询持久化的提案状态。
- Vercel 实例不支持运行时热插拔。插件在 `plugins/` 中随 Function 打包；增加插件后重新部署。
- `/api/*`、`/media/*`、`/plugin-assets/*` 的重写均直接指向 `/api/[...path]`；不要依赖重写后的 `/api/...` 再次匹配重写规则。`functions.excludeFiles` 使用字符串格式。
- 口语模考原声按 ≤3.5 MB 分批上传到 `POST /api/speaking/mock/uploads`，每个请求上限 3.75 MiB；全部批次完成后以 JSON 调用 `POST /api/speaking/mock/assessment`。服务端预算 120 秒，浏览器 140 秒；`vercel.json` 的 `maxDuration` 为 180 秒并依赖 Fluid Compute。旧版 multipart 整包提交继续支持，上限仍为 4 MiB。
- 临时对象路径为 `speaking-temp/<accountId>/<examId>/batch-<index>.bin`，批次头记录每轮 MP3 偏移；`speaking_mock_exams` 表记录批次、终评租约（240 秒）与结果缓存。评分成功、主动放弃或上传阶段离开即尽力删除；异常遗留由清理任务删除。
- `vercel.json` 的 `crons` 每天 19:00 UTC（台北 03:00）调用 `/api/maintenance/speaking-temp`。设置 `CRON_SECRET` 后 Vercel 自动带 `Authorization: Bearer`；未设置或令牌不符时该路由返回 401。Hobby 的 Cron 每天最多一次，实际触发时间可能偏移；本机可用 `npm run speaking:cleanup`。
- `npm run cloud:migrate` 会以 schema version 4 创建 `speaking_mock_exams`，可重复运行；旧表与旧记录不变。
- `/speaking-recorder-worklet.js` 由 Vite 构建为同源静态脚本，满足 `script-src 'self'`；`@breezystack/lamejs` 的 LGPL 声明随 `/licenses/lamejs-LGPL.txt` 分发。
- 删除或重建 Neon/Blob 会影响云端档案或内容。把环境变量配置到 Preview 时会与 Production 使用相同资源，若需隔离请分别配置独立数据库和 Blob Store。

## 实时口语地域

Vercel Function 出口无法连接百炼北京实时 NLB。2026-12-05 的生产日志在 hkg1、sin1、hnd1 均为 `UND_ERR_CONNECT_TIMEOUT`（`47.94.20.201:443`、`101.201.58.201:443` 连接超时）；同一域名从本机和新加坡代理直连正常，所以不是密钥、模型或业务空间配置问题。修改 `vercel.json` 的 `regions` 不能解决；`origin/main` 的 direct 模式也不能解决，签发临时 Key 仍要请求同一域名，浏览器直连还会被百炼 SDP 接口的 CORS 预检拦截。

云端请使用百炼新加坡地域：

1. 在百炼控制台切换到新加坡地域，创建或选择业务空间，开通 `qwen3.8-omni-flash-realtime`，并确认可用的音色（默认 `Tina`，不可用时设置 `IELTS_SPEAKING_VOICE`）。
2. 把该业务空间的域名写入 Vercel 生产环境 `IELTS_REALTIME_HOST`：`<业务空间ID>.ap-southeast-1.maas.aliyuncs.com`，并使用同地域的 `DASHSCOPE_API_KEY`。
3. 重新部署后，用真实口语模考验证 `/api/speaking/sdp` 返回 200，服务端日志不再出现 `UND_ERR_CONNECT_TIMEOUT`。

## 本机与云端分离

本机仍可运行 SQLite 版本。部署过程从不复制 `.data/learning.sqlite`，也不提交 `.data/`。Neon 保存各账号独立的档案和用量。音频和题目按内容导入命令上传。

## 部署验收

完整交卷测试使用临时 Neon 数据库，只复制题库，不复制学习档案。可用 `deploy --prod --skip-domain` 创建不绑定正式域名的暂存生产部署，单独覆盖 `DATABASE_URL`、测试登录配置并关闭测试用 AI 请求。只验证音频读取时可保持生产 Blob 原配置；验证分批上传与终评时必须使用独立的 Preview Blob Store 和可写令牌，不要把生产 Blob 读写令牌复制到预览环境。媒体代理显式使用已配置的 Blob 令牌，避免 SDK 自动选择其他凭据。

验证组卷、快照、草稿、判分、复习、真实音频 Range、分批上传、终评与清理后，再以正常生产配置部署并绑定正式域名。部署后设置 `CRON_SECRET`，手动请求一次维护路由核对删除计数：

```sh
curl -fsS -H "Authorization: Bearer $CRON_SECRET" https://你的域名/api/maintenance/speaking-temp
```

在正式域名检查登录、题库、插件和媒体，并比较原草稿；用两个验收账号分别检查草稿、结果、口语复盘和模型用量。验收结束移除临时部署，再删除该临时数据库。

AI 验收需要一次真实导师请求；`aiConfigured: true` 仅表示三个配置项存在，不能证明模型仍可用。模型停用时先核对同一服务当前模型列表，在取得模型切换授权后更新 `IELTS_AI_MODEL` 并重新部署；不自动回退到其他模型或付费型号。
