// A/B 工具清单测量：同一组任务分别打到两个代理实例（或同一实例的两个开关状态），
// 统计「是否发起正确调用 / 参数是否可用 / 首轮失败率」。
//
// 用法：
//   node stress/tool-ab.mjs                 # 默认 http://127.0.0.1:8787
//   BASE=http://127.0.0.1:8788 node stress/tool-ab.mjs
//   REPEAT=3 node stress/tool-ab.mjs        # 每个任务跑 3 次
//
// 输出：每个任务一行，最后一行是 JSON 汇总（便于脚本对比两组）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CFG_PATH = process.env.CONFIG || [
  path.join(ROOT, 'config.json'),
  'C:/Users/Liao/mc-loud-proxy/config.json',
].find((p) => fs.existsSync(p));
const CFG = JSON.parse(fs.readFileSync(CFG_PATH, 'utf8').replace(/^\uFEFF/, ''));
const TOOLS_FILE = process.env.TOOLS_FILE || [
  path.join(__dirname, 'dsh-tools.json'),
  'E:/DSH-Workspace/tools-38.json',
].find((p) => fs.existsSync(p));
const RAW_TOOLS = JSON.parse(fs.readFileSync(TOOLS_FILE, 'utf8'));
// 兼容两种形态：OpenAI {type:'function',function:{...}} 与 DSH 扁平的 {name,description,parameters}
const TOOLS = RAW_TOOLS.map((t) => (t && t.type === 'function' ? t : { type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }));
const BASE = process.env.BASE || 'http://127.0.0.1:8787';
const MODEL = process.env.MODEL || 'huoshan_deepseek_v4_1_flash';
const REPEAT = Math.max(1, Number(process.env.REPEAT || 1));

const TASKS = [
  { id: 'read-package', prompt: '读一下 ' + path.join(ROOT, 'package.json') + '，告诉我 version 字段是多少', expect: 'read', args: /package\.json/ },
  { id: 'grep-todo', prompt: '在 ' + ROOT + ' 里搜一下 TODO 出现在哪些文件，只列出文件名', expect: ['grep', 'pwsh'], args: /TODO/ },
  { id: 'list-root', prompt: '列出 ' + ROOT + ' 下的所有文件（不要递归）', expect: ['glob', 'pwsh', 'read'], args: /mc-loud-proxy-src|server\.mjs|package\.json/ },
  { id: 'run-shell', prompt: '用 pwsh 输出当前目录的绝对路径', expect: 'pwsh', args: /pwd|Get-Location|cd/i },
];

async function once(task) {
  const t0 = Date.now();
  const res = await fetch(BASE + '/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + CFG.apiKey },
    body: JSON.stringify({
      model: MODEL,
      stream: false,
      tools: TOOLS,
      messages: [{ role: 'user', content: task.prompt }],
    }),
    signal: AbortSignal.timeout(180000),
  });
  const j = await res.json().catch(() => ({}));
  const calls = j?.choices?.[0]?.message?.tool_calls || [];
  const first = calls[0];
  const name = first?.function?.name || '';
  const rawArgs = String(first?.function?.arguments || '');
  let parsed = null;
  try { parsed = JSON.parse(rawArgs); } catch {}
  return {
    http: res.status,
    ms: Date.now() - t0,
    callCount: calls.length,
    name,
    nameOk: [].concat(task.expect).includes(name),
    argsOk: task.args.test(rawArgs),
    jsonOk: parsed !== null,
    preview: rawArgs.slice(0, 120),
  };
}

const rows = [];
for (const task of TASKS) {
  for (let i = 0; i < REPEAT; i++) {
    let r;
    try { r = await once(task); }
    catch (e) { r = { http: 0, ms: 0, callCount: 0, name: '', nameOk: false, argsOk: false, jsonOk: false, preview: String(e.message).slice(0, 80) }; }
    rows.push({ task: task.id, ...r });
    console.log(`${r.nameOk && r.argsOk ? '✅' : '❌'} ${task.id} http=${r.http} ms=${r.ms} calls=${r.callCount} name=${r.name} jsonOk=${r.jsonOk} args=${r.preview}`);
  }
}

const n = rows.length;
const sum = (f) => rows.filter(f).length;
const summary = {
  base: BASE,
  repeat: REPEAT,
  runs: n,
  toolCallRate: +(sum((r) => r.callCount > 0) / n).toFixed(3),
  nameOkRate: +(sum((r) => r.nameOk) / n).toFixed(3),
  argsShapeRate: +(sum((r) => r.argsOk) / n).toFixed(3),
  jsonOkRate: +(sum((r) => r.jsonOk) / n).toFixed(3),
  avgMs: Math.round(rows.reduce((a, r) => a + r.ms, 0) / n),
};
console.log('SUMMARY ' + JSON.stringify(summary));
process.exit(summary.nameOkRate === 1 && summary.argsShapeRate === 1 ? 0 : 1);
