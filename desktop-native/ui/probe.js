// S5 宿主安全前提的运行期探针：严格 CSP 下只用 self 脚本；
// 把 __TAURI__ 的存在性POST给同进程 Rust 控制面（不依赖 Tauri IPC）。
fetch('http://127.0.0.1:8788/__shell/tauri-probe', {
  method: 'POST',
  headers: { 'content-type': 'text/plain' },
  body: typeof window.__TAURI__
}).catch(function () {});
document.getElementById('probe').textContent = '__TAURI__ = ' + (typeof window.__TAURI__);
