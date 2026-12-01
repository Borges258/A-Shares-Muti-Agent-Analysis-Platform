import { createWebServer } from "../operations/web_server.js";

const port = Number(process.env.WEB_PORT ?? 3210);
if (!Number.isInteger(port) || port < 1024 || port > 65535) {
  console.error("网页端口需在 1024 至 65535 之间。");
  process.exit(2);
}
const server = createWebServer();
server.on("error", () => { console.error("网页服务暂时无法启动，请检查端口是否已被占用。"); process.exitCode = 1; });
server.listen(port, "127.0.0.1", () => console.log(`本地投研工作台：http://127.0.0.1:${port}（仅本机；可显式初始化并开启AI模拟交易，真实资金交易未接入）`));
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => server.close());
