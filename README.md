# LSN22 Handover — ระบบติดตามงานส่งห้องพัก

โครงการ Life Sathorn Narathiwas 22 (416 ห้อง, อาคาร A/B)

- เว็บ: https://lsn22-handover.pages.dev/
- ข้อมูล: Google Sheet (อ่านสดผ่าน gviz, หัวคอลัมน์แถว 2, แถว 1 = สรุปของทีม)

## โครงสร้าง

```
site/
  index.html      แดชบอร์ดทั้งหมด (ไฟล์เดียว — นี่คือต้นฉบับจริง)
  _worker.js      Pages Functions: login admin, /__config, /__send, /__cron (D1 + Resend + LINE)
backend/
  schema.sql      ตาราง D1 (store k/v)
  SETUP.md        วิธีตั้งค่า backend + รายการ secret
  scheduler/      Worker lsn22-scheduler (cron 0,30 * * * *) เรียก /__cron ของ Pages
```

## Deploy

**อัตโนมัติ:** push เข้า `main` → GitHub Actions deploy ให้เอง
(`site/**` → Pages, `backend/scheduler/**` → Worker) ต้องมี repo secret `CLOUDFLARE_API_TOKEN`
(สิทธิ์ Cloudflare Pages: Edit + Workers Scripts: Edit) — สั่งรันเองได้ที่แท็บ Actions → Run workflow

**สำรอง (PowerShell):**

```powershell
# เว็บ
cd D:\Sandbox\nara22; npx wrangler pages deploy site --project-name=lsn22-handover

# scheduler (เฉพาะเมื่อแก้ backend/scheduler)
cd D:\Sandbox\nara22\backend\scheduler; npx wrangler deploy
```

## Secrets

ทุก secret เก็บใน Cloudflare (ดู `backend/SETUP.md`) — **ห้าม commit token/รหัสผ่านลง repo**
