// kind=driver 插件：codex 适配层。命令/argv 由宿主从 driver-specs.json 注入，
// 这里只表达 codex 的输出行为差异（登录提示、限流行 → 事件）。
const c = JSON.parse(host.driver_context());
const raw = host.seam("process.run", JSON.stringify({ cmd: c.command, args: c.args }));
const r = JSON.parse(raw);
const data = r.ok ? r.data : { exit_code: -1, stdout: "", stderr: String(r.error || "") };
const out = String(data.stdout || "") + "\n" + String(data.stderr || "");
if (/login/i.test(out)) {
  host.emit(JSON.stringify({ kind: "driver-probe", vendor: "codex", signal: "auth_hint" }));
}
host.emit(JSON.stringify({ kind: "driver-result", data: data }));
