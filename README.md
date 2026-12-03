# 像场 Studio · 商品图 Agent

一个基于 Dify Chatflow 的商品场景图生成 Demo。上传商品照、选择画面比例与场景类型，即可通过自有聊天界面查看生成进度和下载图片。

## 功能

- 一张商品图，七种画面比例：1:1、3:4、4:3、2:3、3:2、16:9、9:16。
- 三种场景：两种都要、纯商品展示场景、人机交互场景。
- 生成 1–4 张，默认 2 张。
- 浏览器内处理 HEIC / HEIF 手机照片、方向校正、压缩到 3 MB 以内。
- 对话式创作、真实 Dify 节点进度、图片墙、放大和单张下载。
- API Key 仅在服务端使用；本地采用 AES-256-GCM 加密存储。
- 提供 Netlify 后台任务适配，避免长时间生成触发普通请求的超时限制。

## 本地运行

需要 Node.js 22.13 或以上版本，推荐 Node.js 24。

```sh
npm ci
npm run configure
npm run dev
```

`npm run configure` 会提示输入你自己的 Dify 应用 API Key，输入不会回显。然后打开终端显示的本地地址，通常是 `http://127.0.0.1:5173`。

也可以仅在服务端设置 `DIFY_API_KEY`。不要使用 `VITE_` 或 `NEXT_PUBLIC_` 等前端环境变量存放密钥。

## Dify 应用要求

应用类型必须为 **Chatflow**，并发布以下输入变量：

| 变量 | 类型 | 用途 |
| --- | --- | --- |
| `product_image` | 单文件 / 图片 | 上传的商品图 |
| `ratio` | 选择 | 上述七种比例 |
| `scene` | 选择 | 上述三种场景 |
| `count` | 数字 | 生成数量 |

后端使用 `POST /files/upload` 上传文件，使用 `POST /chat-messages` 的流式模式运行 Chatflow；不会错误地调用 Workflow 的运行接口。

官方参考：[Chatflow API](https://docs.dify.ai/en/api-reference/guides/chatflow)、[发送消息](https://docs.dify.ai/en/api-reference/chat-messages/send-chat-message)、[文件上传](https://docs.dify.ai/en/api-reference/files/upload-file)。

## 部署到 Netlify

仓库已包含 `netlify.toml` 与完整的 Functions 代码：

- 构建命令：`npm run build`
- 发布目录：`dist`
- 函数目录：`netlify/functions`

在 Netlify 服务端环境中配置以下变量，不能提交到仓库：

| 环境变量 | 内容 |
| --- | --- |
| `DIFY_API_KEY` | 你自己的 Dify 应用密钥 |
| `SESSION_SECRET` | 随机 32 字节密钥的 Base64 编码，用于保护会话和文件令牌 |

也支持不设置明文 `DIFY_API_KEY`，改用 `DIFY_KEY_CIPHERTEXT` 和 `DIFY_MASTER_KEY`，在服务端解密 Dify 密钥。变量应设为 Secret，并包含 Functions 作用域；修改后重新部署。

线上生成采用后台函数，进度存入 Netlify Blobs，页面每两秒读取实际事件。任务最长等待约十分钟。任务、文件令牌约 24 小时有效；每天定时清理过期缓存。后台函数有一次性调用凭证，避免平台重试重复触发收费生成。

保持站点的团队登录保护，或在公开开放生成前配置适合你的访问控制。代码公开不等于自动公开 Dify 密钥，也不等于生成服务已经上线。

## 验收

上传商品照，选择参数后生成。检查实际节点进度、结果数量、商品外观一致性、实际图片比例和原图下载。模型实际返回数量可能与请求不同，界面会如实提示。

本地 `npm run build` 包含 TypeScript 检查。按项目要求，没有添加自动化测试。真实商品照生成仍需提供图片并完成端到端验收；不使用演示图片冒充生成结果。

## 目录

- `app/page.tsx`：生成页面、浏览器压缩、对话、图片墙。
- `app/globals.css`：桌面与手机样式。
- `server/`：本地开发 API 与加密密钥配置。
- `netlify/functions/`：云端上传、后台生成、进度、停止及下载接口。
- `netlify/lib/`：服务端会话、Dify 流式事件处理和图片下载逻辑。

`.secrets/`、`.env*`、`.netlify/`、生成图片、构建产物、依赖和本地备份都不纳入版本控制。
