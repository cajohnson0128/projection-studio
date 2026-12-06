// Set-up commands an operator runs on the server (never through the API):
//   node --experimental-strip-types api/bin/admin.ts create-firm <slug> "<Firm name>" <admin email>
//   (reads the admin's starting password from ADMIN_PASSWORD)
import { openDb, defaultDbUrl } from '../src/db.ts';
import { createFirm, audit } from '../src/store.ts';
import { hashPassword, newId, now, passwordProblem } from '../src/auth.ts';

const [cmd, ...a] = process.argv.slice(2);
const db = await openDb(defaultDbUrl());
if (cmd === 'create-firm') {
  const [slug, name, email] = a, pw = process.env.ADMIN_PASSWORD || '';
  const pp = passwordProblem(pw); if (!slug || !name || !email || pp) { console.error(pp || 'usage: create-firm <slug> "<name>" <admin email>'); process.exit(1); }
  const f = await createFirm(db, slug, name, { twoPersonApproval: true });
  await db.run('INSERT INTO users (id, firm_id, email, name, role, pw_hash, created_at) VALUES (?,?,?,?,?,?,?)', [newId(), f.id, email.toLowerCase(), '', 'admin', hashPassword(pw), now()]);
  await audit(db, f.id, 'operator', 'firm.create', slug);
  console.log(`Created firm ${slug} with admin ${email}.`);
} else { console.error('commands: create-firm'); process.exit(1); }
await db.close();
