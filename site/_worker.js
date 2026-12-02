// _worker.js — LSN22 handover: static site + admin API + notifications (Cloudflare Pages advanced mode)
// Binding : DB (D1).  Secrets/vars: BASIC_PASS, CRON_SECRET,
//   RESEND_API_KEY, RESEND_FROM, LINE_TOKEN, LINE_TO, SITE_URL, [SHEET_ID, SHEET_GID]
const SHEET_ID_DEFAULT = "11UzkjrqpPN_QMMM5UyoUzGCV3SUc3jMs3yK671qnmg0";
const SHEET_GID_DEFAULT = "980438913";
const THM = ["ม.ค.","ก.พ.","มี.ค.","เม.ย.","พ.ค.","มิ.ย.","ก.ค.","ส.ค.","ก.ย.","ต.ค.","พ.ย.","ธ.ค."];
const THDAY = ["อาทิตย์","จันทร์","อังคาร","พุธ","พฤหัสบดี","ศุกร์","เสาร์"];
const RECV_RE = /รับมอบ|รับห้อง/;
const DEFAULT_CONFIG = {users:[{email:"admin",role:"admin"}],mail:{on:false,dow:"จันทร์",time:"07:00",recipients:[]},line:{on:false,events:{pass:true,recv:true}}};

export default {
  async fetch(request, env) { return handle(request, env); },
  async scheduled(event, env, ctx) { ctx.waitUntil(runDue(env, "scheduled")); }
};

async function handle(request, env) {
  const url = new URL(request.url), p = url.pathname;
  if (p === "/__logout") return logout();
  if (p === "/__login" && request.method === "POST") return login(request, env);
  if (p === "/__config") {
    if (!isAdmin(request)) return json({ ok:false, error:"unauthorized" }, 401);
    if (request.method === "GET")  return getConfig(env);
    if (request.method === "POST") return saveConfig(request, env);
  }
  if (p === "/__send" && request.method === "POST") {
    if (!isAdmin(request)) return json({ ok:false, error:"unauthorized" }, 401);
    return sendNow(request, env);
  }
  if (p === "/__linepreview" && request.method === "GET") {
    if (!isAdmin(request)) return json({ ok:false, error:"unauthorized" }, 401);
    return linePreview(env);
  }
  if (p === "/__linesend" && request.method === "POST") {
    if (!isAdmin(request)) return json({ ok:false, error:"unauthorized" }, 401);
    return lineSendManual(request, env);
  }
  if (p === "/__cron" && request.method === "POST") {
    if ((request.headers.get("x-cron-secret") || "") !== (env.CRON_SECRET || " no-secret "))
      return json({ ok:false }, 401);
    return json(await runDue(env, "cron-http"));
  }
  return env.ASSETS.fetch(request);
}

function isAdmin(request) {
  return /(?:^|; )role=admin(?:;|$)/.test(request.headers.get("Cookie") || "");
}
async function login(request, env) {
  let pw = "";
  try { const f = await request.formData(); pw = (f.get("password") || "").toString(); } catch (e) {}
  if (env.BASIC_PASS && safeEqual(pw, env.BASIC_PASS)) {
    return new Response(JSON.stringify({ ok:true, role:"admin" }), { status:200, headers:{
      "content-type":"application/json; charset=utf-8",
      "Set-Cookie":"role=admin; Path=/; Secure; SameSite=Lax; Max-Age=604800" }});
  }
  return json({ ok:false }, 401);
}
function logout() {
  return new Response(null, { status:302, headers:{
    "Location":"/", "Set-Cookie":"role=; Path=/; Secure; SameSite=Lax; Max-Age=0" }});
}
function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let out = 0; for (let k=0;k<a.length;k++) out |= a.charCodeAt(k) ^ b.charCodeAt(k);
  return out === 0;
}
function json(o, status) {
  return new Response(JSON.stringify(o), { status: status||200, headers:{ "content-type":"application/json; charset=utf-8" }});
}

async function storeGet(env, k, def) {
  try { const r = await env.DB.prepare("SELECT v FROM store WHERE k=?").bind(k).first();
        return r ? JSON.parse(r.v) : def; } catch (e) { return def; }
}
async function storePut(env, k, v) {
  await env.DB.prepare("INSERT INTO store(k,v) VALUES(?1,?2) ON CONFLICT(k) DO UPDATE SET v=?2")
    .bind(k, JSON.stringify(v)).run();
}

async function getConfig(env) {
  const cfg = await storeGet(env, "admin_config", DEFAULT_CONFIG);
  return json({ ok:true, config:cfg, flags:{
    lineReady: !!(env.LINE_TOKEN && env.LINE_TO),
    mailReady: !!env.RESEND_API_KEY }});
}
async function saveConfig(request, env) {
  let body; try { body = await request.json(); } catch (e) { return json({ ok:false, error:"bad json" }, 400); }
  const c = body && body.config ? body.config : body;
  if (!c || typeof c !== "object") return json({ ok:false, error:"no config" }, 400);
  const clean = {
    users: Array.isArray(c.users) ? c.users.map(u=>({email:String(u.email||""),role:u.role==="admin"?"admin":"viewer"})).filter(u=>u.email) : [],
    mail: {
      on: !!(c.mail && c.mail.on),
      dow: (c.mail && c.mail.dow) || "จันทร์",
      time: (c.mail && /^\d{2}:\d{2}$/.test(c.mail.time)) ? c.mail.time : "07:00",
      recipients: (c.mail && Array.isArray(c.mail.recipients) ? c.mail.recipients : [])
        .map(r=>({ email:String(r.email||""), daily:!!r.daily, weekly:!!r.weekly, active:r.active!==false }))
        .filter(r=>r.email)
    },
    line: { on: !!(c.line && c.line.on),
      events: { pass: !(c.line && c.line.events && c.line.events.pass===false),
                recv: !(c.line && c.line.events && c.line.events.recv===false) } }
  };
  await storePut(env, "admin_config", clean);
  return json({ ok:true, config:clean });
}

function cellVal(cell, type) {
  if (!cell) return null;
  let v = cell.v;
  if (v === null || v === undefined || v === "") return (cell.f!=null && cell.f!=="") ? cell.f : null;
  if (type === "date" || type === "datetime") {
    const m = /Date\((\d+),(\d+),(\d+)/.exec(String(v));
    if (m) return m[1] + "-" + String(+m[2]+1).padStart(2,"0") + "-" + String(+m[3]).padStart(2,"0");
    return (cell.f!=null) ? cell.f : String(v);
  }
  if (typeof v === "number" && cell.f!=null && type!=="number") return cell.f;
  return v;
}
async function fetchSheet(env) {
  const id = env.SHEET_ID || SHEET_ID_DEFAULT, gid = env.SHEET_GID || SHEET_GID_DEFAULT;
  const u = "https://docs.google.com/spreadsheets/d/"+id+"/gviz/tq?gid="+gid+"&tqx=out:json&headers=1&range=A2:BZ2000&t="+Date.now();
  const res = await fetch(u);
  const t = await res.text();
  const s = t.indexOf("{"), e = t.lastIndexOf("}");
  const j = JSON.parse(t.slice(s, e+1));
  const cols = j.table.cols.map(c=>(c.label||c.id||"").trim());
  const types = j.table.cols.map(c=>c.type);
  let rows = j.table.rows.map(tr => (tr.c||[]).map((cell,i)=>cellVal(cell, types[i])));
  rows = rows.filter(r => r.some(x => x!=null && String(x).trim()!==""));
  const ci = {}; cols.forEach((h,i)=>ci[h]=i);
  return { cols, rows, ci };
}
function colIdx(ci) {
  return {
    bldg: ci["อาคาร"], room: ci["ROOM"], sendQAD: ci["ส่งตรวจ QA DEFECT"],
    stQAP: ci["สถานะ QA PASS"], qap1: ci["ส่งตรวจ QA PASS ครั้งที่ 1"], qap2: ci["ส่งตรวจ QA PASS ครั้งที่ 2"], qap3: ci["ส่งตรวจ QA PASS ครั้งที่ 3"],
    cust1: ci["ลูกค้านัดตรวจ ครั้งที่ 1"], cust2: ci["ลูกค้านัดตรวจ ครั้งที่ 2"], cust3: ci["ลูกค้านัดตรวจ ครั้งที่ 3"],
    custStatus: ci["สถานะส่งห้องลูกค้า"]!=null ? ci["สถานะส่งห้องลูกค้า"] : ci["สถานะห้องพัก"]
  };
}
function parseD(v) {
  if (v==null) return null; const s=String(v).trim(); if(!s) return null;
  const m=s.match(/^(\d{4})-(\d{2})-(\d{2})/); if(m) return new Date(+m[1],+m[2]-1,+m[3]);
  const TH={"ม.ค.":0,"ก.พ.":1,"มี.ค.":2,"เม.ย.":3,"พ.ค.":4,"มิ.ย.":5,"ก.ค.":6,"ส.ค.":7,"ก.ย.":8,"ต.ค.":9,"พ.ย.":10,"ธ.ค.":11};
  const m2=s.match(/(\d{1,2})\s*(ม\.ค\.|ก\.พ\.|มี\.ค\.|เม\.ย\.|พ\.ค\.|มิ\.ย\.|ก\.ค\.|ส\.ค\.|ก\.ย\.|ต\.ค\.|พ\.ย\.|ธ\.ค\.)\s*(\d{2,4})/);
  if(m2){ let y=+m2[3]; if(y<100)y=2000+y; else if(y>2500)y-=543; return new Date(y, TH[m2[2]], +m2[1]); }
  return null;
}
function isRecv(r, C) { return C.custStatus!=null && RECV_RE.test(String(r[C.custStatus]!=null?r[C.custStatus]:"")); }
function qapLastD(r, C) { return parseD(r[C.qap3]) || parseD(r[C.qap2]) || parseD(r[C.qap1]); }
const MROWS = [
  { id:"qadf", label:"ส่งตรวจ QA DEFECT" },
  { id:"pass", label:"ผ่าน QA PASS" },
  { id:"cust", label:"ลูกค้าเข้าตรวจ" },
  { id:"done", label:"ลูกค้ารับห้อง" }
];
function stageDatesSrv(rows, C) {
  const o = { qadf:[], pass:[], cust:[], done:[] };
  for (const r of rows) {
    const d = parseD(r[C.sendQAD]); if (d) o.qadf.push(d);
    if (String(r[C.stQAP]).trim()==="QA PASS") { const dp = qapLastD(r, C) || parseD(r[C.sendQAD]); if (dp) o.pass.push(dp); }
    const dc = parseD(r[C.cust1]); if (dc) o.cust.push(dc);
    if (isRecv(r, C)) { const dd = parseD(r[C.cust3]) || parseD(r[C.cust2]) || parseD(r[C.cust1]) || qapLastD(r, C); if (dd) o.done.push(dd); }
  }
  return o;
}
function cntDays(ds, nowMid, lo, hi) { const t = nowMid.getTime(); let n = 0; for (const d of ds) { const g = (t - d.getTime())/86400000; if (g>=lo && g<hi) n++; } return n; }
function statOf(ds, total, nowMid) {
  const done = ds.length;
  return { done, pct: total?Math.round(done/total*100):0, thisWk: cntDays(ds,nowMid,0,7), lastWk: cntDays(ds,nowMid,7,14), v4: cntDays(ds,nowMid,0,28)/4 };
}
function mCountSrv(ds, mo) { let n=0; for (const d of ds) if (d.getFullYear()===mo.y && d.getMonth()===mo.m) n++; return n; }
function monthsRangeSrv(sdAll, nowMid) {
  const arr = [].concat(sdAll.qadf, sdAll.pass, sdAll.cust, sdAll.done);
  const end = new Date(nowMid.getFullYear(), nowMid.getMonth(), 1);
  let start = end;
  if (arr.length) { let mn = arr[0]; for (const d of arr) if (d < mn) mn = d; start = new Date(mn.getFullYear(), mn.getMonth(), 1); }
  const out = []; let c = new Date(start);
  while (c <= end) { out.push({ y:c.getFullYear(), m:c.getMonth(), label: THM[c.getMonth()] + " " + String(c.getFullYear()+543).slice(-2) }); c = new Date(c.getFullYear(), c.getMonth()+1, 1); }
  return out;
}
function buildReport(rows, C) {
  const bkk = bkkNow();
  const nowMid = new Date(bkk.getUTCFullYear(), bkk.getUTCMonth(), bkk.getUTCDate());
  const sdAll = stageDatesSrv(rows, C);
  const months = monthsRangeSrv(sdAll, nowMid);
  const mk = rs => { const sd = stageDatesSrv(rs, C); const total = rs.length; const stat = {}; for (const m of MROWS) stat[m.id] = statOf(sd[m.id], total, nowMid); return { total, sd, stat }; };
  const A = rows.filter(r=>String(r[C.bldg]||"").trim()==="A");
  const B = rows.filter(r=>String(r[C.bldg]||"").trim()==="B");
  return { months, scopes: [
    Object.assign({ key:"all", label:"ทั้งโครงการ" }, mk(rows)),
    Object.assign({ key:"A", label:"อาคาร A" }, mk(A)),
    Object.assign({ key:"B", label:"อาคาร B" }, mk(B))
  ]};
}
function roomsAt(rows, C) {
  const pass=[], recv=[];
  for (const r of rows) {
    const room = String(r[C.room]!=null?r[C.room]:"").trim(); if(!room) continue;
    const b = String(r[C.bldg]||"").trim();
    const key = (b && !room.toUpperCase().startsWith(b.toUpperCase())) ? b+"-"+room : room;
    if (String(r[C.stQAP]).trim()==="QA PASS") pass.push(key);
    if (isRecv(r, C)) recv.push(key);
  }
  return { pass, recv };
}

function sameDay(a, b) { return a.getFullYear()===b.getFullYear() && a.getMonth()===b.getMonth() && a.getDate()===b.getDate(); }
function roomKey(r, C) {
  const room = String(r[C.room]!=null?r[C.room]:"").trim(); if (!room) return "";
  const b = String(r[C.bldg]||"").trim();
  return (b && !room.toUpperCase().startsWith(b.toUpperCase())) ? b+"-"+room : room;
}
function roomsToday(rows, C, nowMid) {
  const pass=[], recv=[];
  for (const r of rows) {
    const key = roomKey(r, C); if (!key) continue;
    if (String(r[C.stQAP]).trim()==="QA PASS") { const d = qapLastD(r,C) || parseD(r[C.sendQAD]); if (d && sameDay(d, nowMid)) pass.push(key); }
    if (isRecv(r, C)) { const d = parseD(r[C.cust3]) || parseD(r[C.cust2]) || parseD(r[C.cust1]) || qapLastD(r,C); if (d && sameDay(d, nowMid)) recv.push(key); }
  }
  return { pass, recv };
}
function notifyText(env, cur, newPass, newRecv, ev, title) {
  const url = env.SITE_URL || "https://lsn22-handover.pages.dev";
  const CAP = 60;
  const listOf = a => a.slice(0,CAP).join(", ") + (a.length>CAP ? " …(+"+(a.length-CAP)+")" : "");
  const out = [title];
  if (ev.pass !== false && newPass.length) {
    out.push("\n✅ ห้องผ่าน QA PASS ใหม่ " + newPass.length + " ห้อง");
    out.push("ห้อง: " + listOf(newPass));
    out.push("รวมผ่าน QA PASS แล้ว " + cur.pass.length + " ห้อง");
  }
  if (ev.recv !== false && newRecv.length) {
    out.push("\n🔑 ลูกค้ารับห้องใหม่ " + newRecv.length + " ห้อง");
    out.push("ห้อง: " + listOf(newRecv));
    out.push("รวมลูกค้ารับห้องแล้ว " + cur.recv.length + " ห้อง");
  }
  out.push("\n🔗 " + url);
  return out.join("\n");
}
async function previewPayload(env, title, rows, ci) {
  const cfg = await storeGet(env, "admin_config", DEFAULT_CONFIG);
  const ev = (cfg.line && cfg.line.events) || {};
  if (!rows) ({ rows, ci } = await fetchSheet(env));
  const C = colIdx(ci);
  const cur = roomsAt(rows, C);
  const prev = await storeGet(env, "line_state2", null);
  let newPass = [], newRecv = [], note = "";
  if (prev) {
    newPass = cur.pass.filter(x => !prev.pass.includes(x));
    newRecv = cur.recv.filter(x => !prev.recv.includes(x));
  }
  if (newPass.length || newRecv.length) note = "ห้องใหม่ที่ยังไม่ได้แจ้ง";
  else {
    const bkk = bkkNow();
    const nowMid = new Date(bkk.getUTCFullYear(), bkk.getUTCMonth(), bkk.getUTCDate());
    const td = roomsToday(rows, C, nowMid);
    newPass = td.pass; newRecv = td.recv;
    note = (newPass.length || newRecv.length) ? "ไม่มีห้องค้างแจ้ง — แสดงรายการของวันนี้แทน" : "วันนี้ยังไม่มีห้องใหม่ — แก้ข้อความได้ตามต้องการ";
  }
  const url = env.SITE_URL || "https://lsn22-handover.pages.dev";
  const text = (newPass.length || newRecv.length)
    ? notifyText(env, cur, newPass, newRecv, ev, title)
    : title + "\n\nรวมผ่าน QA PASS แล้ว " + cur.pass.length + " ห้อง\nรวมลูกค้ารับห้องแล้ว " + cur.recv.length + " ห้อง\n\n🔗 " + url;
  return { text, note, newPass:newPass.length, newRecv:newRecv.length, totalPass:cur.pass.length, totalRecv:cur.recv.length };
}
async function linePreview(env) {
  try {
    const p = await previewPayload(env, "🔔 LSN22 แจ้งเตือน · " + fmtThai(bkkNow()));
    return json(Object.assign({ ok:true }, p));
  } catch (e) { return json({ ok:false, error:"อ่านข้อมูลจาก Google Sheet ไม่สำเร็จ" }); }
}
async function lineSendManual(request, env) {
  if (!(env.LINE_TOKEN && env.LINE_TO)) return json({ ok:false, reason:"ยังไม่ได้ตั้ง LINE_TOKEN/LINE_TO" });
  let body; try { body = await request.json(); } catch (e) { body = {}; }
  const text = String(body.text||"").trim();
  if (!text) return json({ ok:false, reason:"ไม่มีข้อความ" });
  const lr = await sendLine(env, text);
  if (!lr.ok) return json({ ok:false, reason:"LINE "+lr.status+": "+(lr.body||"").slice(0,200) });
  if (body.markSent) {
    try { const { rows, ci } = await fetchSheet(env); await storePut(env, "line_state2", roomsAt(rows, colIdx(ci))); } catch (e) {}
  }
  return json({ ok:true });
}
function bkkNow() { return new Date(Date.now() + 7*3600*1000); }
function hhmmSlot(d) { const h=d.getUTCHours(), m=d.getUTCMinutes()<30?0:30; return String(h).padStart(2,"0")+":"+String(m).padStart(2,"0"); }
function thaiDay(d) { return THDAY[d.getUTCDay()]; }
function fmtThai(d) { return d.getUTCDate()+" "+THM[d.getUTCMonth()]+" "+(d.getUTCFullYear()+543); }

function pct(n, t) { return t>0 ? Math.round(n/t*100) : 0; }
function emailHtml(rep, now, type, env) {
  const url = env.SITE_URL || "https://lsn22-handover.pages.dev";
  const TH = "padding:5px 8px;border:1px solid #b9c2d0;background:#5b9bd5;color:#fff;text-align:center;white-space:nowrap";
  const THL = "padding:5px 8px;border:1px solid #b9c2d0;background:#5b9bd5;color:#fff;text-align:left;white-space:nowrap";
  const TD = "padding:4px 8px;border:1px solid #b9c2d0;text-align:right;white-space:nowrap";
  const TDL = "padding:4px 8px;border:1px solid #b9c2d0;text-align:left;white-space:nowrap";
  const TDC = "padding:4px 6px;border:1px solid #b9c2d0;text-align:center;white-space:nowrap";
  const mhead = rep.months.map(mo=>`<th style="${TH}">${mo.label}</th>`).join("");
  const table = sc => {
    const head = `<tr><th style="${THL}">สถานะห้องพัก</th><th style="${TH}">ทำแล้ว</th><th style="${TH}">%</th><th style="${TH}">สัปดาห์นี้</th><th style="${TH}">สัปดาห์ก่อน</th><th style="${TH}">เฉลี่ย 4 สัปดาห์</th>${mhead}</tr>`;
    const body = MROWS.map(m=>{ const t=sc.stat[m.id];
      const mc = rep.months.map(mo=>`<td style="${TDC}">${mCountSrv(sc.sd[m.id],mo)||""}</td>`).join("");
      return `<tr><td style="${TDL}">${m.label}</td><td style="${TD}">${t.done} / ${sc.total}</td><td style="${TD}">${t.pct}%</td><td style="${TD}">${t.thisWk}</td><td style="${TD}">${t.lastWk}</td><td style="${TD}">${t.v4.toFixed(1)}</td>${mc}</tr>`;
    }).join("");
    return `<h3 style="margin:18px 0 6px;color:#0b3d91;font:600 15px sans-serif">${sc.label} (${sc.total} ห้อง)</h3><table style="border-collapse:collapse;font:12px sans-serif;color:#1a1a1a">${head}${body}</table>`;
  };
  const blocks = rep.scopes.map(table).join("");
  return `<div style="font-family:sans-serif;background:#fff;color:#1a1a1a;padding:8px">
    <h2 style="margin:0 0 2px">รายงานความก้าวหน้างานส่งห้องพัก — ${type==="daily"?"รายวัน":"รายสัปดาห์"}</h2>
    <div style="color:#555;font-size:13px">โครงการ Life Sathorn Narathiwas 22 · ณ วันที่ ${fmtThai(now)}</div>
    <div style="color:#888;font-size:11px;margin:4px 0 2px">ตัวเลขรายเดือน = จำนวนห้องที่ถึงสถานะนั้นในเดือนนั้น (เลื่อนดูแนวนอนได้)</div>
    ${blocks}
    <p style="margin-top:18px"><a href="${url}" style="background:#2563eb;color:#fff;padding:9px 16px;border-radius:8px;text-decoration:none;font:600 13px sans-serif">เปิด Dashboard สด &#8599;</a></p>
    <div style="color:#888;font-size:11px;margin-top:14px">อีเมลนี้ส่งอัตโนมัติจากระบบติดตามงานส่งห้องพัก</div></div>`;
}
function lineText(rep, now, env) {
  const url = env.SITE_URL || "https://lsn22-handover.pages.dev";
  let t = "📊 LSN22 อัปเดต (" + fmtThai(now) + ")";
  for (const sc of rep.scopes) {
    const q=sc.stat.qadf, p=sc.stat.pass, c=sc.stat.cust, d=sc.stat.done;
    t += "\n\n" + sc.label + " (" + sc.total + ")"
       + "\n• QA DEFECT " + q.done + " (" + q.pct + "%)"
       + "\n• QA PASS " + p.done + " (" + p.pct + "%)"
       + "\n• เข้าตรวจ " + c.done + " (" + c.pct + "%)"
       + "\n• รับห้อง " + d.done + " (" + d.pct + "%)";
  }
  return t + "\n\n🔗 " + url;
}

async function sendEmail(env, to, subject, html) {
  if (!env.RESEND_API_KEY) return { ok:false, status:0, body:"no RESEND_API_KEY" };
  try {
    const r = await fetch("https://api.resend.com/emails", { method:"POST", headers:{
      "Authorization":"Bearer "+env.RESEND_API_KEY, "content-type":"application/json" },
      body: JSON.stringify({ from: env.RESEND_FROM || "onboarding@resend.dev", to:[to], subject, html }) });
    let body=""; try { body = await r.text(); } catch (e) {}
    return { ok:r.ok, status:r.status, body };
  } catch (e) { return { ok:false, status:0, body:String(e) }; }
}
async function sendLine(env, text) {
  if (!(env.LINE_TOKEN && env.LINE_TO)) return { ok:false, status:0, body:"no LINE config" };
  try {
    const r = await fetch("https://api.line.me/v2/bot/message/push", { method:"POST", headers:{
      "Authorization":"Bearer "+env.LINE_TOKEN, "content-type":"application/json" },
      body: JSON.stringify({ to: env.LINE_TO, messages:[{ type:"text", text }] }) });
    let body=""; try { body = await r.text(); } catch (e) {}
    return { ok:r.ok, status:r.status, body };
  } catch (e) { return { ok:false, status:0, body:String(e) }; }
}
async function emailDigest(env, type, rep, now, cfg) {
  const rc = (cfg.mail.recipients||[]).filter(r=>r.active && (type==="daily"?r.daily:r.weekly)).map(r=>r.email);
  if (!rc.length) return { sent:0, of:0 };
  const subject = "[LSN22] รายงาน"+(type==="daily"?"รายวัน":"รายสัปดาห์")+" "+fmtThai(now);
  const html = emailHtml(rep, now, type, env);
  let sent = 0, err = "";
  for (const to of rc) { const r = await sendEmail(env, to, subject, html); if (r.ok) sent++; else err = "Resend "+r.status+": "+(r.body||"").slice(0,180); }
  return { sent, of: rc.length, err };
}

async function sendNow(request, env) {
  let body; try { body = await request.json(); } catch (e) { body = {}; }
  const type = body.type === "weekly" ? "weekly" : "daily";
  const channel = body.channel || "both";
  const cfg = await storeGet(env, "admin_config", DEFAULT_CONFIG);
  const { rows, ci } = await fetchSheet(env);
  const C = colIdx(ci); const now = bkkNow(); const rep = buildReport(rows, C);
  const out = { ok:true, type };
  if (channel === "email" || channel === "both") {
    if (!env.RESEND_API_KEY) out.email = { ok:false, reason:"ยังไม่ได้ตั้ง RESEND_API_KEY" };
    else out.email = await emailDigest(env, type, rep, now, cfg);
  }
  if (channel === "line" || channel === "both") {
    if (!(env.LINE_TOKEN && env.LINE_TO)) out.line = { ok:false, reason:"ยังไม่ได้ตั้ง LINE_TOKEN/LINE_TO" };
    else { const p = await previewPayload(env, "🔔 LSN22 แจ้งเตือน (ทดสอบ) · " + fmtThai(now), rows, ci);
      const lr = await sendLine(env, p.text);
      out.line = lr.ok ? { ok:true } : { ok:false, reason:"LINE "+lr.status+": "+(lr.body||"").slice(0,200) }; }
  }
  return json(out);
}

async function runDue(env, src) {
  const out = { ran: src, ts: new Date().toISOString(), actions: [] };
  const cfg = await storeGet(env, "admin_config", DEFAULT_CONFIG);
  let rows, ci;
  try { ({ rows, ci } = await fetchSheet(env)); } catch (e) { out.error = "sheet " + e; return out; }
  const C = colIdx(ci); const now = bkkNow(); const rep = buildReport(rows, C);

  if (cfg.line && cfg.line.on && env.LINE_TOKEN && env.LINE_TO) {
    const cur = roomsAt(rows, C);
    const prev = await storeGet(env, "line_state2", null);
    if (prev) {
      const ev = cfg.line.events || {};
      const newPass = cur.pass.filter(x => !prev.pass.includes(x));
      const newRecv = cur.recv.filter(x => !prev.recv.includes(x));
      const sendPass = (ev.pass !== false) && newPass.length > 0;
      const sendRecv = (ev.recv !== false) && newRecv.length > 0;
      if (sendPass || sendRecv) {
        const lr = await sendLine(env, notifyText(env, cur, newPass, newRecv, ev, "🔔 LSN22 แจ้งเตือน · " + fmtThai(bkkNow())));
        out.actions.push("line:"+((sendPass?1:0)+(sendRecv?1:0))+(lr.ok?"":" FAIL "+lr.status));
      }
    }
    await storePut(env, "line_state2", cur);
  }

  if (cfg.mail && cfg.mail.on && env.RESEND_API_KEY) {
    if (hhmmSlot(now) === cfg.mail.time) {
      const d = await emailDigest(env, "daily", rep, now, cfg); out.actions.push("email-daily:"+d.sent+"/"+d.of);
      if (thaiDay(now) === cfg.mail.dow) {
        const w = await emailDigest(env, "weekly", rep, now, cfg); out.actions.push("email-weekly:"+w.sent+"/"+w.of);
      }
    }
  }
  return out;
}
