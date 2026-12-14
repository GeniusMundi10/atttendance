// PURPOSE: Fail when CODEMAP.md names a missing file or leaves out a source file.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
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

if (missing.length) console.error('CODEMAP.md names files that do not exist:\n  ' + missing.join('\n  '))
if (unlisted.length) console.error('Source files missing from CODEMAP.md:\n  ' + unlisted.join('\n  '))
if (missing.length || unlisted.length) process.exit(1)
