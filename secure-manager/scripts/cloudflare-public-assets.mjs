// GitHub Pages / Cloudflare Pages: publish only explicitly reviewed assets.
// New root-level .js, .html or credential files must never be copied automatically.
export const publicAssets=Object.freeze([
  'index.html',
  'style.css',
  'app.js',
  'shift-aggregation.js',
  'encrypted-vault.js',
  'biometric-prf.js',
  'biometric-settings.js',
  'encrypted-auth.js',
  'secure-session.js',
  'secure-bootstrap.js',
  'sync-journal.js',
  'sync-differences.js',
  'secure-sync-controller.js',
  'print-pdf.js',
  'backup-dialog.js',
  'employee-dialog.js',
  'employee-identity.js',
  'store-dialog.js',
  'state-manager.js',
  'week-finalization.js',
  'cloud-sync.js',
  'employee-view-config.js',
  'employee-view-bridge.js',
  'employee-view-coordinator.js',
  'employee-view-queue.js',
  'employee-view-projection.js',
  'employee-view-week.js',
  'schedule-sync.js',
  'supabase-config.js',
  'model.js',
  'stores.js',
  'crypto-backup.js',
  'birthdays.js',
  'birthday-ui.js',
  'holidays.js',
  'manifest.webmanifest',
  'icon.svg',
  'icon-180.png',
  'icon-192.png',
  'icon-512.png',
  'sw.js',
  '_headers',
]);

// Both deployment gates validate the exact reviewed list, not just its size.
export function assertReviewedAssets(names){
 if(!Array.isArray(names)||names.length!==publicAssets.length||new Set(names).size!==publicAssets.length||publicAssets.some(name=>!names.includes(name)))throw Error('Unreviewed asset set');
 return names.filter(name=>name!=='_headers').length;
}
