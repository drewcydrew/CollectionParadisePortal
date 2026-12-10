-- Reference schema for connect-pg-simple session store used by server.js.
-- Table is auto-created at boot via createTableIfMissing: true; this file
-- is kept for manual provisioning / review, matching repo migration conventions.

CREATE TABLE IF NOT EXISTS "user_sessions" (
  "sid" varchar NOT NULL COLLATE "default",
  "sess" json NOT NULL,
  "expire" timestamp(6) NOT NULL,
  CONSTRAINT "user_sessions_pkey" PRIMARY KEY ("sid")
);

CREATE INDEX IF NOT EXISTS "IDX_user_sessions_expire" ON "user_sessions" ("expire");
