import { readdirSync } from 'node:fs';

const excluded = new Set([
  '.git', '.tmp', 'node_modules', 'dist', 'src/tokens/build', 'tests/rules/fixtures',
]);
const directories = [''];

for (const directory of directories) {
  for (const entry of readdirSync(directory || '.', { withFileTypes: true })) {
    const file = directory ? `${directory}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (!excluded.has(file)) {
        directories.push(file);
      }
    } else if (/\.css$/i.test(file)) {
      if (!file.startsWith('src/ui/')) {
        console.error(`scout/css-location: ${file}`);
        process.exitCode = 1;
      } else if (file !== 'src/ui/global.css' && !file.endsWith('.module.css')) {
        console.error(`scout/css-module: ${file}`);
        process.exitCode = 1;
      }
    }
  }
}
