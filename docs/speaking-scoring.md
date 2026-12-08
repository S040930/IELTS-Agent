# 雅思口语评分与验收

口语模考与单项练习共用 [评分量表与证据校验](../src/shared/speaking-review.ts)。提示词用原创英文概述四项标准的 Band 1–9，逐项对照相邻档位，并要求每个分数附本场证据。模考综合三个 Part，单项练习仅评当前样本。四项都有分时，模考取等权平均并四舍五入至最近半分。复盘按账号保存分数、评语、分 Part 点评和转写；原始音频不进入数据库。 [IELTS 官方档位](https://ielts.org/cdn/ielts-guides/ielts-speaking-band-descriptors.pdf) · [IELTS 官方评分标准](https://ielts.org/take-a-test/your-results/ielts-scoring-in-detail)

## 模考终评架构

1. **考中只保留一条实时 WebRTC 会话。** AI 考官连续主持 Part 1、2、3，不再在会话末尾向实时模型追加整场评分请求。实时模型按最多 100 轮、累计 600 秒保留音频，长考时早期音频会被淘汰，因此它只负责对话、转写和计时。 [百炼模型上下文](https://help.aliyun.com/zh/model-studio/qwen3-8-omni-flash-realtime)
2. **按正式作答轮次录音。** 考生点开考时只调用一次 `getUserMedia`，同一 `MediaStream` 同时送入 WebRTC 和 `AudioWorklet`。身份核验、Part 2 一分钟准备期和考官播音期间不采集。每次正式开麦新建一条 `RecordedTurn`；收麦后 `AudioWorklet` 停止该轮，主线程把 128 帧音频块转发给同源模块 Worker。
3. **在 Worker 内完成重采样与编码。** Worker 将设备音频线性重采样为 22.05 kHz 单声道，用约 10 毫秒的窗口检测静音。裁剪首尾静音时以 90 分位能量作参考而不是单个峰值，避免一次碰麦或点击把整段回答截成爆音；首尾各保留 0.4 秒余量，回答内部的停顿也保留。使用 `@breezystack/lamejs` 编码为 32 kbps MP3，编码完成后立即释放该轮 PCM。全静音或短于 0.35 秒的轮次不进入终评。纯澄清轮保留在转写中，但不计入终评材料。
4. **考后分批上传整场原声。** 考官结束语播完、麦克风关闭并等待末段转写最多 4 秒后，页面按 Part/作答顺序把 MP3 装成每批不超过 3.5 MB 的批次（最多 4 批），逐批 multipart 上传到 `POST /api/speaking/mock/uploads`；每个请求仍低于 4 MiB。服务端校验场次 UUID、批次编号、片段编号、MP3 头和大小后，把每批写成一个私有临时对象 `speaking-temp/<accountId>/<examId>/batch-<index>.bin`；对象头记录每轮 MP3 的偏移和长度。`speaking_mock_exams` 一行/场记录状态、批次清单与总字节。成功批次保留在页面内存中，网络失败只重传未成功批次；重复上传同一批幂等覆盖。
5. **清单终评一次完成。** 全部批次上传后，页面以 JSON 调用 `POST /api/speaking/mock/assessment`，只提交 `examId` 与转写清单。服务端核对 `audio:true` 的 `sampleId` 集合与已存批次完全一致，读取 1–3 个批次对象并按偏移切回每轮 MP3，再调用同一百炼业务空间的 `/compatible-mode/v1/chat/completions`，默认模型 `qwen3.8-omni-flash`，`stream: true`、`stream_options.include_usage`、`modalities: ["text"]`、`reasoning_effort: "medium"`。提示词按 `sampleId` 交错插入文本标记与 `input_audio`（`data:audio/mp3;base64,...`），模型一次返回四项评分、总评建议、范例改写和 Part 1/2/3 分段点评。服务端只拼接 `delta.content`，忽略 `delta.reasoning_content`；单次预算 120 秒，浏览器提交超时 140 秒。旧版 multipart 整包提交接口继续保留，兼容旧页面。
6. **并发、缓存与生命周期。** 服务端用 `speaking_mock_exams` 的 `assessing` 租约限制同一考试并发终评；租约 240 秒未更新（大于 180 秒函数上限）才允许接管。成功后结果与用量写入该行，同 `examId` 且清单相同的重试直接返回缓存，不再调用模型或重复记账；随后删除本场临时对象。失败时保留音频供「重试终评」，选择「保存转写并结束」或上传阶段离开页面时尽力删除。异常遗留由 `vercel.json` 的每日 Cron 调用 `/api/maintenance/speaking-temp` 清理（`CRON_SECRET` 保护），默认保留 24 小时，实际执行时间受平台调度影响。每账号 12 MB、全局 120 MB 的临时音频配额防止打满 Blob。`maxDuration` 为 180 秒，依赖已开启的 Fluid Compute。

### 临时录音生命周期与配额

- **存储**：云端为私有 Blob，本机为 `.data/speaking-temp/<accountId>/<examId>/`。均不生成公开 URL，不写入历史记录。
- **大小**：单批音频 ≤3.5 MB，单场 ≤5.5 MB（20 分钟、32 kbps 上限约 4.8 MB），最多 40 轮、4 批。
- **保留**：终评成功、主动放弃、上传阶段离开页面时删除；异常遗留默认 24 小时，`SPEAKING_TEMP_TTL_HOURS` 可调。完成结果缓存保留 7 天；超过 48 小时的无主对象由清理任务兜底删除。
- **配额**：每账号活跃临时音频 ≤12 MB（超限 429），全局 ≤120 MB（超限 503）；上传限流 20 批/15 分钟，终评限流 6 次/15 分钟。
- **并发**：同一 `(账号, examId)` 同时只有一个终评；重复上传同批覆盖对象并保持幂等。

### 单项练习的录音边界

单项练习与模考共用同一套 Worklet/Worker，但对话由实时模型自由进行，因此额外做了以下保护：

- 开始前先做一次麦克风检测（连续 4 帧有声）；检测不到声音时不进入通话。练习和模考的开始区都可以选择输入设备，授权后显示设备名；切换设备或插拔设备会清除已通过的检测结果，开始时重新检测。
- 考官响应开始时关闭考生麦克风，等远端音频静音约 200 ms 后再恢复；门控期间迟到的 VAD 项不会进入录音或转写。
- Worklet 在没有活动轮次时持续保留最近 0.8 秒音频；VAD `speech_started` 到达后把这 0.8 秒补到该轮开头，避免首词被网络延迟切掉。
- 练习结束先禁用麦克风轨道而不是立即 `stop()`，Part 1/3 分别等待 5/6 秒让服务端 VAD 提交末段并返回转写，然后关闭连接。
- 复盘请求失败时保留原声与转写，页面提供「重试复盘」或「只保存转写」；两种操作都失败前不会静默丢弃本次内容。

### 终评证据校验

应用可以校验考生作答编号、转写引文及对应 MP3 是否实际提交：

- `fluency` 与 `pronunciation` 各至少引用 **2 个不同 Part** 的 `sampleId`，且每个 `sampleId` 确有有效 MP3；不足时该分项为 `null`。
- `vocabulary` 与 `grammar` 的每条证据必须带原文引文，并能在对应 `sampleId` 的转写中逐字匹配；否则该分项为 `null`。
- `partReviews[part]` 的 `sampleIds` 必须全部属于该 Part，跨 Part 串段引用会被丢弃。
- 某个 Part 无可用原声时，返回 `missingAudioParts`；该 Part 不计流利度和发音，词汇与语法仍可结合转写证据评估，其余有充分证据的分项继续评分。
- 旧版 `SpeakingMockRecord` 没有新增可选字段，仍可正常读取；无需数据库迁移。

## 失败状态

复盘区分以下情况，界面分别提示：

- **评分失败**：原实时会话在结束前中断、终评请求超时、限流或返回内容无法解析。记录保存 `reviewFailure`（`no_answers`、`timeout`、`disconnected`、`invalid`、`unavailable`、`payload_too_large`），已有转写照常保留。
- **原声不可用**：浏览器不支持 `AudioWorklet`/Worker、录音初始化失败，或全部作答轮次都被判定为静音。考试本身不中断，结束后只保存转写，不发起计费终评。
- **上传失败**：网络、限流或临时存储失败时页面显示已上传批次数，提供「继续上传」与「保存转写并结束」，只重传未成功批次。上传失败只是页面状态，不新增持久化枚举；保存转写时仍记 `unavailable`。服务端返回 `422 upload_incomplete` 时清空批次记录并重新上传；`410 upload_expired` 或 `429 upload_quota` 时提示只能保存转写。
- **证据不足**：终评正常返回，但某一项缺少可核实的音频或转写证据。该分项为 `null` 并说明原因，总分显示「证据不足」，不按缺失证据扣分。
- **终评失败后待处理**：已上传的临时音频保留在服务端；页面提供「重试终评」（不再重传音频）或「保存转写并结束」（删除临时音频）。终评进行中离开页面只中止前端请求，服务端完成或由清理任务兜底。
- **保存失败**：终评结果已生成，但写入历史失败。页面保留结果并提供「重试保存」，只重送 JSON。

`reviewFailure`、`partReviews`、`missingAudioParts` 都是可选字段，本轮不新增枚举值。原始音频只作为终评的临时输入，不进入历史记录、不提供事后重评；结果缓存只用于当前考试的重试，不替代历史记录。

### 真实体积压测（2026-12-07）

本机用 `tools/benchmark-omni-assessment.ts` 合成 68 个片段、1204.3 秒、4.62 MB MP3（24 kHz/32 kbps）的整场请求，base64 后约 6.17 MB，模型 `qwen3.8-omni-flash`、`reasoning_effort=medium`：

- HTTP 200，四项评分均有效；TTFT 6.7 秒，首个 `content` 65.4 秒，总耗时 82.4 秒。
- usage：`prompt_tokens` 16,705（audio 8,305、text 8,400），`completion_tokens` 5,476（reasoning 4,301、text 1,175）；按项目 `omniAssessmentUsage` 的北京费率折算约 ¥0.087/场。
- 实际模考上限 40 片段/20 分钟，请求不会大于该压测；22.05 kHz/32 kbps 的字节数由码率决定，与 24 kHz 版本基本相同。
- 结论：兼容模式接受约 6.2 MB base64 的整场请求，82 秒总耗时低于 120 秒服务端预算和 140 秒浏览器超时。云端仍需用新加坡业务空间复测，Vercel 无法直连北京。

自动化链路测试 `test/speaking-upload-full-size.test.ts` 用 40 段、1195.7 秒、4.78 MB 的合成 MP3 走完整流程：装成 2 批经真实 HTTP 路由写入本机文件存储，终评时按批次偏移切回每轮原声并只调用一次模型，成功后删除临时文件；同时校验每批请求低于 3.75 MiB、模型 base64 载荷超过 6 MB、缓存重试不再调用模型或重复切片。

## 官方样本盲测

从官方考官点评页面选择以下片段。官方标签供测试者核对。只有确认样本可以提交到百炼用于本次测试后，才将音频送入模型。仓库仅记录出处和评分结果。 [IELTS 官方样本](https://ielts.org/organisations/ielts-for-organisations/understanding-ielts-scoring/resources-for-setting-your-ielts-scores) · [样本使用条款](https://ielts.org/legal/ielts-copyright-and-trade-mark-statement)

| 样本 | Part | 参考分 |
| --- | --- | ---: |
| Tina | 2 | 5.0 |
| Stephen | 3 | 6.0 |
| Michal | 2 | 6.5 |
| Alexandra | 3 | 7.0 |
| Monika | 3 | 8.0 |
| Anuradha | 3 | 9.0 |

1. 用服务端百炼凭证启动 `npm run dev`，在本机网页登录测试账号。每段样本准备对应题目、考官提问、考生原声和对齐的英文转写。按作答轮次切分，只保留考生说话，统一使用同一组音频文件和转写。打开已登录页面的开发者工具，导入 [盲测工具](../tools/speaking-benchmark.ts)。工具通过与应用相同的 WebRTC 端点连接，每次调用使用一个全新会话。
2. 在浏览器中准备 `sample`。`part` 为数字，`task` 和 `questions` 为题目和考官问题。`answers` 为对象数组，每项包含 `audio`（本地文件选择器返回的 `File`，也可传 `Blob`）和该段的 `transcript`。输入中省略参考分、考官评语和文件名。太长的停顿可能令 VAD 提交多个音频项。出现这类错误时沿停顿切分音频并同步转写，再用相同文件重跑全部四次。

   ```js
   const { runSpeakingBenchmark } = await import('/tools/speaking-benchmark.ts');
   const runs = [];
   for (const variant of ['baseline', 'rubric', 'rubric', 'baseline']) {
     runs.push(await runSpeakingBenchmark(sample, variant));
   }
   console.table(runs.map(({ variant, band }) => ({ variant, band })));
   ```

3. 记录两版评分及其与参考分的绝对差、同版本两次评分的差、null 次数、以及逐项证据和考官评语的一致性。样本的真实标签只在评分结束后记入结果。发布门槛为新版 12 次评分中至少 10 次落在参考分 ±0.5 内，平均绝对误差不高于旧版。缺分计为未命中，单独报告覆盖率；新版出现缺分时，平均误差仅在两版均有分的配对上计算。逐条听原声检查发音和流利度，遇到虚构的引文或听感证据先修正再重测。此处的对照是片段表现，整场成绩还需预览验收。

音频以实时速度通过 WebRTC 发送，每段额外约 4 秒等待 VAD 收尾。24 次试验预计约 60–100 分钟，按六个样本分批执行。浏览器每个会话一次只解码一个片段；两分钟单声道音频按 48 kHz 浮点采样约占 22 MiB，另有压缩文件和浏览器缓冲。主要资源开销是模型推理和实时播放，本机磁盘仅存测试材料和结果。

## 预览验收

运行 `npm test` 与 `npm run build`。在预览环境使用获授权的测试音频，确认现有 CSP（`default-src 'self'; script-src 'self'`）下同源 `/speaking-recorder-worklet.js` 和 MP3 Worker 没有报错，并记录各 Part 的提交数、MP3 字节数、可取得的音频时长和通过校验的证据来源，再人工对照实际听感。

- **CSP 与兼容性**：在 Chrome 与 Safari（含扬声器与蓝牙耳机）完整跑通模考，确认开麦首词与到时末句无丢失，Worklet/Worker 在严格 CSP 下正常加载。
- **分批上传**：至少跑 1 场超过 10 分钟、产生 2 个批次的模考，确认页面显示批次进度、服务端 `speaking_mock_exams` 状态正确、临时目录/对象在终评成功后清空；核对每批音频 ≤3.5 MB、每个请求 ≤4 MiB。
- **终评与长考压力测试**：使用 [benchmark-omni-assessment.ts](../tools/benchmark-omni-assessment.ts) 及授权测试音频执行至少 1 场超过 600 秒原声的输入压测，确认兼容模式接受约 6.4 MB base64 的整场请求，人工核对早、中、晚停顿、重音和语调辨认准确度。
- **正常长考**：至少跑 3 场正常长考，核对服务端耗时与用量记账、分 Part 点评只引用本 Part 的 `sampleId`。
- **异常路径**：断网/限速令第二批失败，确认只重传第二批且「继续上传」可用；终评失败后确认只重试终评、不重传音频；核对 `409 assessment_busy`、`422 upload_incomplete`、`410 upload_expired`、`429 upload_quota` 的提示；选择「保存转写并结束」后确认临时对象已删除。
- **清理**：设置 `CRON_SECRET` 后手动请求 `/api/maintenance/speaking-temp`，核对过期场次、无主对象和完成缓存行的删除计数；本机运行 `npm run speaking:cleanup`。
- **计费**：核对 `POST /api/speaking/mock/assessment` 的 `prompt_tokens_details.audio_tokens`、`cached_tokens` 与 `completion_tokens`，确认按对应地域费率归入语音用量；重试同一 `examId` 命中结果缓存时不重复记账。
- **兼容性**：用旧版 multipart 整包请求回归一次终评；回看一条没有新增字段的旧记录；确认新表迁移可重复执行。

官方样本对照与真实预览均通过后按 [Vercel 发布流程](deploy-vercel.md) 操作。

## 第三方许可

MP3 编码使用 `@breezystack/lamejs`（LGPL-3.0）。完整声明见 [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md)，许可全文随前端分发于 `/licenses/lamejs-LGPL.txt`。

实现参考了 Bandly 的四维反馈组织及 SpeechRater 的分维度证据、拒评和人工对照方法。 [Bandly](https://github.com/Aman554-EQ/Bandly-IELTS-Speaking-APP) · [ETS SpeechRater](https://onlinelibrary.wiley.com/doi/full/10.1002/ets2.12198)
