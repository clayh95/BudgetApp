// Attach the release tag's package version to Angular's update notifications.
const fs = require('node:fs');
const file = 'dist/BudgetApp/ngsw.json';
const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
manifest.appData = { ...manifest.appData, version: require('../package.json').version };
fs.writeFileSync(file, JSON.stringify(manifest, null, 2));
