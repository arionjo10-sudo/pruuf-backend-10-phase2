// Builds a static copy of the citizen app and the staff console for GitHub Pages into docs/ (index.html, admin/, assets/).
// The app code is unchanged; only the API layer is swapped for browser-only versions (web/api-demo.js and web/admin-demo.js).
// Run: npm run build:pages   Then on GitHub: Settings > Pages > Deploy from a branch > main, /docs.
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const web = join(root, 'web');
const out = join(root, 'docs');
const assets = join(out, 'assets');

const must = (text, find, replace, file) => {
  if (!text.includes(find)) throw new Error(`build-pages: expected text not found in ${file}: ${find.slice(0, 60)}`);
  return text.split(find).join(replace);
};

rmSync(assets, { recursive: true, force: true });
for (const d of ['admin', 'wallet', 'verify', 'phone']) rmSync(join(out, d), { recursive: true, force: true });
mkdirSync(assets, { recursive: true });
mkdirSync(join(out, 'admin'), { recursive: true });

for (const f of ['app.css', 'admin.css', 'samples.js', 'format.js', 'side.js', 'notice.js', 'rules.js', 'lowband.js', 'demo-store.js']) cpSync(join(web, f), join(assets, f));
cpSync(join(web, 'api-demo.js'), join(assets, 'api.js'));          // the citizen app's server, in the browser
cpSync(join(web, 'admin-demo.js'), join(assets, 'admin-api.js'));  // the staff console's server, in the browser

let citizen = readFileSync(join(web, 'citizen.js'), 'utf8');
citizen = must(citizen, '<div class="sm mut">Staff console: <a href="/admin">/admin</a></div>',
  '<div class="sm mut">Demo mode: everything runs in your browser. No SMS is sent and no photos leave this page.</div><div class="sm">Staff console: <a href="admin/">open it</a> (logins are on its sign-in page)</div><div class="sm">Demo phone: <a href="phone/">open it</a></div>', 'citizen.js');
writeFileSync(join(assets, 'citizen.js'), citizen);

let admin = readFileSync(join(web, 'admin.js'), 'utf8');
admin = must(admin, "from './api.js'", "from './admin-api.js'", 'admin.js');
admin = must(admin, 'Demo accounts (development only). Click one to fill the form.', 'Demo accounts for this demo. Click one to fill the form.', 'admin.js');
admin = must(admin, '<span class="envtag">DEV</span>', '<span class="envtag">DEMO</span>', 'admin.js');
writeFileSync(join(assets, 'admin.js'), admin);

let html = readFileSync(join(web, 'index.html'), 'utf8');
html = must(html, 'href="/assets/', 'href="assets/', 'index.html');
html = must(html, 'src="/assets/', 'src="assets/', 'index.html');
writeFileSync(join(out, 'index.html'), html);

let adminHtml = readFileSync(join(web, 'admin.html'), 'utf8');
adminHtml = must(adminHtml, 'href="/assets/', 'href="../assets/', 'admin.html');
adminHtml = must(adminHtml, 'src="/assets/', 'src="../assets/', 'admin.html');
writeFileSync(join(out, 'admin', 'index.html'), adminHtml);

// Phase 2 demo (simulated credential, wallet and verifier). Static build only: the real server has no issuer.
for (const f of ['core.js', 'env.js', 'wallet.js', 'verify.js', 'phone.js', 'messages.js', 'p2.css', 'phone.css', 'wallet.webmanifest']) cpSync(join(web, 'p2', f), join(assets, f));
for (const page of ['wallet', 'verify', 'phone']) {
  mkdirSync(join(out, page), { recursive: true });
  cpSync(join(web, 'p2', `${page}.html`), join(out, page, 'index.html'));
}

// If Pages is set to serve the repo root instead of /docs, GitHub would show the README. This root page sends visitors on.
writeFileSync(join(root, 'index.html'), '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>PRUUF Verify</title><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="0; url=docs/"><link rel="canonical" href="docs/"></head><body><p>Opening PRUUF Verify… <a href="docs/">Continue</a></p></body></html>\n');
writeFileSync(join(root, '.nojekyll'), '');
writeFileSync(join(out, '.nojekyll'), ''); // serve files as they are, no Jekyll processing

console.log('GitHub Pages build written to docs/ (index.html, admin/, wallet/, verify/, phone/, assets/).');
