import { buildContext, closeContext } from '../bootstrap.js';
import { createAdmin, type Role } from '../services/admin.js';

/** Usage: ADMIN_PASSWORD='...' npm run admin:create -- reviewer@example.com "Reviewer Name" reviewer|admin|auditor */
const [email, name, role] = process.argv.slice(2);
const password = process.env.ADMIN_PASSWORD;
if (!email || !name || !['reviewer', 'admin', 'auditor'].includes(role ?? '') || !password) {
  console.error('Usage: ADMIN_PASSWORD=<12+ chars> npm run admin:create -- <email> "<name>" <reviewer|admin|auditor>');
  process.exit(1);
}
const ctx = await buildContext();
try {
  const id = await createAdmin(ctx, { email, name, role: role as Role, password });
  console.log(`created ${role} ${email} (${id})`);
} finally {
  await closeContext(ctx);
}
