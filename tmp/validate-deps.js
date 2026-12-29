// Validate every dependency range in a package.json against the live npm registry
const fs = require('fs');
const { execSync } = require('child_process');

const file = process.argv[2];
const pkg = JSON.parse(fs.readFileSync(file, 'utf8'));
const deps = { ...pkg.dependencies, ...pkg.devDependencies };

const bad = [];
let checked = 0;
for (const [name, range] of Object.entries(deps)) {
  checked++;
  try {
    execSync(`npm view '${name}@${range}' version`, { stdio: 'pipe' });
    process.stdout.write('.');
  } catch (e) {
    bad.push(`${name}@${range}`);
    process.stdout.write('X');
  }
}
console.log('');
console.log(`checked: ${checked}`);
if (bad.length) {
  console.log('INVALID SPECIFIERS:');
  bad.forEach(b => console.log('  - ' + b));
} else {
  console.log('ALL SPECIFIERS VALID');
}
