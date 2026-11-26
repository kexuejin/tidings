// 新厂商适配层：与 codex 不同，输出需要额外包一层 vendor 标记。
// 这个差异完全在插件内表达，宿主没有为 new-vendor 写任何代码。
const c = JSON.parse(host.driver_context());
const raw = host.seam("process.run", JSON.stringify({ cmd: c.command, args: c.args }));
const r = JSON.parse(raw);
const data = r.ok ? r.data : { exit_code: -1, stdout: "", stderr: String(r.error || "") };
data.stdout = "vendor:" + String(data.stdout || "");
host.emit(JSON.stringify({ kind: "driver-result", data: data }));
