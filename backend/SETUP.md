# LSN22 — ตั้งค่าระบบหลังบ้าน (Backend) ทีละขั้น

ระบบนี้ทำให้หน้า **admin** ทำงานจริง: จัดการผู้ใช้/ผู้รับ, ส่งรายงานอีเมลอัตโนมัติ, และแจ้งเตือน LINE

## ภาพรวมสถาปัตยกรรม
- **Pages (`lsn22-handover`)** — เว็บ + API + โลจิกส่งทั้งหมด ผูกกับ **D1** (ฐานข้อมูล) และเก็บคีย์เป็น **secret**
- **Worker `lsn22-scheduler`** — ตัวเล็ก ทำหน้าที่ยิง cron ทุก 30 นาที ไปเรียก `/__cron` ของ Pages (Pages รัน cron เองไม่ได้)
- **อีเมล** = Resend API · **LINE** = Messaging API push · **ข้อมูล** = อ่านสดจาก Google Sheet ฝั่ง server

> ข้อจำกัดที่ต้องรู้: LINE แจ้งเตือนแบบ *poll ทุก ~30 นาที* (ไม่ใช่ทันที เพราะข้อมูลอยู่บน Google Sheet ไม่มี webhook). อีเมลเป็นสรุป HTML + ลิงก์ (ไม่แนบ PDF).

---

## สิ่งที่ต้องมีก่อน
- ล็อกอิน wrangler แล้ว: `npx wrangler login`
- LINE **Channel Access Token (Messaging API)** + **Group ID** (บอทต้องอยู่ในกลุ่มนั้น)
- บัญชี **Resend** + โดเมนที่ verify แล้ว (ถ้ายังไม่ verify ใช้ `onboarding@resend.dev` ส่งได้เฉพาะถึงอีเมลตัวเองเพื่อทดสอบ)

---

## ขั้นที่ 1 — สร้าง D1 + ตาราง + ผูกกับ Pages
```bash
cd D:\Sandbox\nara22

# 1.1 สร้างฐานข้อมูล (คัดลอก database_id ที่ได้เก็บไว้)
npx wrangler d1 create lsn22

# 1.2 สร้างตาราง + ค่าเริ่มต้น
npx wrangler d1 execute lsn22 --remote --file=backend/schema.sql
```
**1.3 ผูก D1 เข้ากับ Pages (ทำใน Dashboard):**
Cloudflare Dashboard → Workers & Pages → **lsn22-handover** → Settings → **Bindings** → Add → **D1 database**
- Variable name: `DB`
- D1 database: `lsn22`

---

## ขั้นที่ 2 — ตั้ง Secret / ตัวแปรของ Pages
รหัส admin (`BASIC_PASS`) มีอยู่แล้ว เพิ่มที่เหลือ:
```bash
npx wrangler pages secret put RESEND_API_KEY --project-name=lsn22-handover
npx wrangler pages secret put LINE_TOKEN     --project-name=lsn22-handover
npx wrangler pages secret put LINE_TO        --project-name=lsn22-handover   # groupId เช่น Cxxxxxxxx
npx wrangler pages secret put CRON_SECRET    --project-name=lsn22-handover   # ตั้งสตริงสุ่มยาวๆ จำไว้ใช้ขั้นที่ 4
```
**ตัวแปรธรรมดา (ตั้งใน Dashboard → Settings → Variables and Secrets → Variables):**
- `RESEND_FROM` = อีเมลผู้ส่งที่ verify แล้ว เช่น `report@yourdomain.com`
- `SITE_URL` = `https://lsn22-handover.pages.dev`

---

## ขั้นที่ 3 — Deploy Pages (โค้ดใหม่)
```bash
cd D:\Sandbox\nara22; npx wrangler pages deploy site --project-name=lsn22-handover
```

---

## ขั้นที่ 4 — Deploy Worker ตัวส่ง cron
```bash
cd D:\Sandbox\nara22\backend\scheduler
npx wrangler deploy
# ใส่ CRON_SECRET ให้ตรงกับที่ตั้งใน Pages ขั้น 2
npx wrangler secret put CRON_SECRET
```
ถ้า `SITE_URL`/PAGES ไม่ใช่ค่า default ให้แก้ `PAGES_URL` ใน `backend/scheduler/wrangler.toml` ให้ตรง แล้ว deploy ซ้ำ

**ทดสอบ cron ด้วยมือ (ไม่ต้องรอ 30 นาที):**
เปิด `https://lsn22-scheduler.<subdomain>.workers.dev/?key=<CRON_SECRET>` — ควรได้ `pinged: 200 ...`

---

## ขั้นที่ 5 — ตรวจสอบ
1. เปิดเว็บ → เข้าสู่ระบบด้วยรหัส admin → แท็บ **admin**
2. ถ้าไม่ขึ้นแถบส้ม "โหมดออฟไลน์" = เชื่อม D1 ได้แล้ว
3. บรรทัดสถานะ LINE ควรเป็น "✓ ตั้ง token + group id แล้ว (ฝั่ง server)"
4. เพิ่มผู้รับอีเมล → กด **📧 ส่งรายวันเดี่ยวนี้** → ควรได้ "ส่งอีเมลแล้ว n/n ราย ✓" และอีเมลเข้าจริง
5. เปิดสวิตช์ LINE → **บันทึกตั้งค่า** → กด **🔔 ส่งข้อความทดสอบ** → ข้อความสรุปเข้ากลุ่ม LINE

---

## หมายเหตุ / แก้ปัญหา
- **แจ้งเตือน LINE ครั้งแรก** จะยังไม่ส่งอะไร (ระบบแค่บันทึกสถานะปัจจุบันไว้เทียบครั้งถัดไป) — ป้องกันสแปมรัวตอนเริ่ม
- **อีเมลไม่เข้า** → เช็ค `RESEND_FROM` ต้องเป็นโดเมนที่ verify กับ Resend แล้ว; ดู log ที่ Resend dashboard
- **LINE ส่งไม่ได้** → บอทต้องอยู่ในกลุ่ม + ใช้ **Messaging API** (ไม่ใช่ LINE Notify ที่ปิดบริการแล้ว) + `LINE_TO` เป็น groupId
- **เวลาส่ง** อิง Asia/Bangkok, ส่งตามช่วง :00/:30 ที่ใกล้เวลาที่ตั้ง
- **ผู้ใช้ (allowlist)** — ตอนนี้ทุก admin ใช้รหัสร่วม (`BASIC_PASS`); ตาราง users เก็บไว้อ้างอิงสิทธิ์/รายชื่อ ถ้าต้องการล็อกอินแยกรายคน + รหัสแยก แจ้งเพิ่มได้ (ต้องแฮชรหัส + จัดการ session)
- **ไฟล์ที่ห้ามลืม deploy**: `site/` (Pages) และ `backend/scheduler/` (Worker)

## รายการ Secret/Var ทั้งหมด
| ที่ | ชื่อ | ชนิด | ตัวอย่าง |
|---|---|---|---|
| Pages | BASIC_PASS | secret | (รหัส admin เดิม) |
| Pages | RESEND_API_KEY | secret | re_xxx |
| Pages | RESEND_FROM | var | report@yourdomain.com |
| Pages | LINE_TOKEN | secret | (channel access token) |
| Pages | LINE_TO | secret | Cxxxxxxxx (groupId) |
| Pages | CRON_SECRET | secret | (สุ่มยาวๆ) |
| Pages | SITE_URL | var | https://lsn22-handover.pages.dev |
| Pages | DB | D1 binding | lsn22 |
| Scheduler | CRON_SECRET | secret | (ตรงกับ Pages) |
| Scheduler | PAGES_URL | var | https://lsn22-handover.pages.dev |


---

## เปลี่ยนกลุ่ม / ปลายทาง LINE ในอนาคต
ระบบส่ง LINE ไปที่ `LINE_TO` (groupId `Cxxxx`) ที่เก็บเป็น secret ถ้าจะเปลี่ยนกลุ่ม:
```bash
cd D:\Sandbox\nara22
npx wrangler pages secret put LINE_TO --project-name=lsn22-handover   # วาง groupId ใหม่
npx wrangler pages deploy site --project-name=lsn22-handover
```
> groupId หาได้จากระบบ webhook เดิมของคุณ (`line-bot.siamkosi.com`) ที่รับ event อยู่แล้ว — ดูจาก log ของมัน ไม่ต้องแตะ webhook ของ LINE channel (มีได้ URL เดียว ห้ามทับของเดิม)
