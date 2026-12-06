// Starts the API. DATABASE_URL=postgres://… for Postgres, sqlite:<file> for a local file (default: ./data/platform.db).
import http from 'node:http';
import { openDb, defaultDbUrl } from '../src/db.ts';
import { createApp } from '../src/server.ts';

const db = await openDb(defaultDbUrl());
const app = createApp(db, { allowOrigins: (process.env.ALLOW_ORIGINS || '').split(',').filter(Boolean), trustProxy: process.env.TRUST_PROXY === '1' });
const port = +(process.env.PORT || 8080);
http.createServer(app).listen(port, () => console.log(`API on :${port} (${db.kind}). Prototype, not for client use.`));
