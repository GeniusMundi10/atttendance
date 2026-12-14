// PURPOSE: Fail when CODEMAP.md names a missing file, leaves out a source file, or its API table differs from the routes.
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { posix } from 'node:path'

const NAMED = /^[\w.[\]/-]+(\.(ts|tsx|kt|kts|java|mjs|js|md|sql|json|css|yml)|\/)$/
const SOURCE = /\.(ts|tsx|kt|java|mjs|js)$/
const SKIPPED = /\.test\.|\.d\.ts$|(^|\/)(tests?|androidTest|migrations)\//

const listed = new Set()
const missing = []
let folder = ''
for (const line of readFileSync('CODEMAP.md', 'utf8').split(/\r?\n/)) {
  // A "###" heading is a folder; names under it may be relative to it.
  if (line.startsWith('#')) folder = line.startsWith('### ') ? line.slice(4).trim() : ''
  if (folder && line.startsWith('### ') && !existsSync(folder)) missing.push(folder)
  for (const [, name] of line.matchAll(/`([^`]+)`/g)) {
    if (!NAMED.test(name)) continue
    const path = [posix.join(folder, name), name].find(candidate => existsSync(candidate))
    if (path) listed.add(path)
    else missing.push(folder ? `${name} (under ${folder})` : name)
  }
}

const unlisted = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { encoding: 'utf8' })
  .split('\n')
  .filter(path => SOURCE.test(path) && !SKIPPED.test(path) && existsSync(path) && !listed.has(path))

// First path segment of every route: what platform/api.ts dispatches, plus the Next route folders that bypass it.
const served = new Set([...readFileSync('platform/api.ts', 'utf8').matchAll(/parts\[0\] === '([\w-]+)'/g)].map(match => match[1]))
for (const entry of readdirSync('apps/web/app/api', { withFileTypes: true })) if (entry.isDirectory() && !entry.name.startsWith('[')) served.add(entry.name)
const table = readFileSync('CODEMAP.md', 'utf8').split('## API prefixes')[1]?.split('\n## ')[0] ?? ''
const documented = new Set(table.split('\n').filter(line => line.startsWith('| `') && !line.startsWith('| `/'))
  .flatMap(line => [...line.split('|')[1].matchAll(/`([^`]+)`/g)].map(match => match[1].split('/')[0])))
const undocumented = [...served].filter(prefix => !documented.has(prefix))
const gone = [...documented].filter(prefix => !served.has(prefix))

if (undocumented.length) console.error('API routes missing from the CODEMAP.md table: ' + undocumented.join(', '))
if (gone.length) console.error('CODEMAP.md lists API routes that do not exist: ' + gone.join(', '))
if (missing.length) console.error('CODEMAP.md names files that do not exist:\n  ' + missing.join('\n  '))
if (unlisted.length) console.error('Source files missing from CODEMAP.md:\n  ' + unlisted.join('\n  '))
if (missing.length || unlisted.length || undocumented.length || gone.length) process.exit(1)
