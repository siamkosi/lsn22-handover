-- LSN22 handover backend — D1 schema
CREATE TABLE IF NOT EXISTS store (
  k TEXT PRIMARY KEY,
  v TEXT NOT NULL
);
-- seed default admin config (users allowlist + mail + line settings; NO secrets here)
INSERT OR IGNORE INTO store(k,v) VALUES(
  'admin_config',
  '{"users":[{"email":"admin","role":"admin"}],"mail":{"on":false,"dow":"จันทร์","time":"07:00","recipients":[]},"line":{"on":false,"events":{"pass":true,"recv":true}}}'
);
