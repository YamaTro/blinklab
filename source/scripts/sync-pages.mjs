#!/usr/bin/env node
/**
 * Allowlisted GitHub Pages payload sync script for BlinkLab.
 *
 * Syncs an existing Vite production build (`source/dist`) plus verified shipped
 * public screen directories (`source/public/{analysis-screens,test-screens}`)
 * into ONLY the four allowlisted repository root payload targets:
 *   - index.html
 *   - assets/
 *   - analysis-screens/
 *   - test-screens/
 *
 * Safety invariants:
 *   - Does NOT run `vite build` / `npm run build`; refuses to run if `dist` is
 *     missing, incomplete, contains unexpected top-level targets, has broken or
 *     non-relative asset references, or diverges from `source/public/`.
 *   - Stages the complete payload in an isolated temporary directory first and
 *     verifies the staged manifest before mutating the repository root.
 *   - Never touches `.git`, `source/`, `test-data/`, `README.md`, `.nojekyll`,
 *     `CNAME`, or any other path outside the four allowlisted targets.
 *   - Removes stale hashed assets from root `assets/` (and stale files in the
 *     allowlisted image directories) that are absent from the new build.
 *   - Idempotent: a second sync against unchanged build outputs produces zero
 *     file mutations and zero `git diff`.
 *
 * Usage (from `blinklab/source` or `blinklab/`):
 *   npm run deploy:pages -- --dry-run
 *   npm run deploy:pages
 *   node source/scripts/sync-pages.mjs [--dry-run]
 */

import { createHash } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, posix, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

export const ALLOWLIST_FILE = 'index.html'
export const ALLOWLIST_DIRS = Object.freeze(['analysis-screens', 'assets', 'test-screens'])
export const ALLOWLIST_TARGETS = Object.freeze([
  'analysis-screens',
  'assets',
  'index.html',
  'test-screens',
])

export const PROTECTED_ROOT_ENTRIES = Object.freeze([
  '.git',
  '.nojekyll',
  'CNAME',
  'PATCH_NOTES.md',
  'README.md',
  'source',
  'test-data',
])

export const REQUIRED_ANALYSIS_SCREENS = Object.freeze([
  'hackathon-page.png',
  'holdout-01-shop.png',
  'holdout-02-delivery-mobile.png',
  'holdout-03-news.png',
  'mobile-signup.png',
  'pitch-slide.png',
  'saas-landing.png',
  'tune-01-course.png',
])

export const REQUIRED_TEST_SCREENS = Object.freeze([
  'holdout-01-shop.png',
  'holdout-02-delivery-mobile.png',
  'holdout-03-news.png',
  'tune-01-course.png',
])

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

const SCRIPT_PATH = fileURLToPath(import.meta.url)
const DEFAULT_SOURCE_DIR = resolve(dirname(SCRIPT_PATH), '..')
const DEFAULT_REPO_ROOT = resolve(DEFAULT_SOURCE_DIR, '..')

export function compareCodeUnits(a, b) {
  return a < b ? -1 : a > b ? 1 : 0
}

function toPosixPath(relPath) {
  return sep === '/' ? relPath : relPath.split(sep).join('/')
}

function sha256Buffer(buf) {
  return createHash('sha256').update(buf).digest('hex')
}

function fail(message) {
  throw new Error(`Pages sync aborted: ${message}`)
}

export function parseArgs(argv) {
  let dryRun = false
  let help = false
  let rootDir = DEFAULT_REPO_ROOT
  let distDir = null
  let publicDir = null

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--dry-run' || arg === '-n') {
      dryRun = true
    } else if (arg === '--help' || arg === '-h') {
      help = true
    } else if (arg === '--root') {
      const next = argv[i + 1]
      if (!next || next.startsWith('-')) fail('missing path argument after --root')
      rootDir = resolve(next)
      i += 1
    } else if (arg === '--dist') {
      const next = argv[i + 1]
      if (!next || next.startsWith('-')) fail('missing path argument after --dist')
      distDir = resolve(next)
      i += 1
    } else if (arg === '--public') {
      const next = argv[i + 1]
      if (!next || next.startsWith('-')) fail('missing path argument after --public')
      publicDir = resolve(next)
      i += 1
    } else {
      fail(`unknown CLI argument "${arg}". Supported flags: --dry-run (-n), --dist <dir>, --public <dir>, --root <dir>, --help (-h)`)
    }
  }

  const resolvedRoot = resolve(rootDir)
  const resolvedDist = distDir ?? join(resolvedRoot, 'source', 'dist')
  const resolvedPublic = publicDir ?? join(resolvedRoot, 'source', 'public')

  return {
    dryRun,
    help,
    rootDir: resolvedRoot,
    distDir: resolvedDist,
    publicDir: resolvedPublic,
  }
}

function printUsage() {
  console.log(
    [
      'Usage: node scripts/sync-pages.mjs [options]',
      '',
      'Syncs an existing Vite production build (source/dist + source/public image dirs)',
      'into the four allowlisted repository root Pages targets:',
      '  index.html, assets/, analysis-screens/, test-screens/',
      '',
      'Options:',
      '  --dry-run, -n     Validate, stage, and print planned changes without mutating root',
      '  --dist <dir>      Override built dist directory (default: <root>/source/dist)',
      '  --public <dir>    Override public assets directory (default: <root>/source/public)',
      '  --root <dir>      Override repository root directory',
      '  --help, -h        Show this help message',
    ].join('\n'),
  )
}

function assertInvariants() {
  const allowSet = new Set(ALLOWLIST_TARGETS)
  for (const protectedEntry of PROTECTED_ROOT_ENTRIES) {
    if (allowSet.has(protectedEntry)) {
      fail(`internal invariant violation: allowlist overlaps protected entry "${protectedEntry}"`)
    }
  }
}

function assertRealDirectory(dirPath, label) {
  if (!existsSync(dirPath)) {
    fail(`${label} is missing at ${dirPath}`)
  }
  const st = lstatSync(dirPath)
  if (st.isSymbolicLink()) {
    fail(`${label} must not be a symbolic link (${dirPath})`)
  }
  if (!st.isDirectory()) {
    fail(`${label} is not a directory (${dirPath})`)
  }
}

function validateRepoRoot(rootDir) {
  assertRealDirectory(rootDir, 'target repository root')

  const pkgPath = join(rootDir, 'source', 'package.json')
  if (!existsSync(pkgPath)) {
    fail(`target root does not look like a BlinkLab checkout (missing ${pkgPath})`)
  }
  let pkg = null
  try {
    pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
  } catch (err) {
    fail(`could not parse ${pkgPath}: ${err instanceof Error ? err.message : String(err)}`)
  }
  if (!pkg || pkg.name !== 'blinklab') {
    fail(`target root package name mismatch in ${pkgPath} (expected "blinklab")`)
  }

  for (const target of ALLOWLIST_TARGETS) {
    const full = join(rootDir, target)
    if (!existsSync(full)) continue
    const st = lstatSync(full)
    if (st.isSymbolicLink()) {
      fail(`existing root target "${target}" is a symbolic link; refusing to mutate`)
    }
    if (target === ALLOWLIST_FILE && !st.isFile()) {
      fail(`existing root target "${target}" is not a regular file`)
    }
    if (target !== ALLOWLIST_FILE && !st.isDirectory()) {
      fail(`existing root target "${target}" is not a directory`)
    }
  }
}

function collectFilesRecursive(baseDir, relPrefix = '', options = {}) {
  const { allowSubdirs = true, requireExt = null, requirePngMagic = false } = options
  const entries = readdirSync(baseDir).sort(compareCodeUnits)
  const manifest = new Map()

  for (const name of entries) {
    if (name.startsWith('.')) {
      fail(`unexpected hidden file or dotfile "${posix.join(relPrefix, name)}" in ${baseDir}`)
    }
    const fullPath = join(baseDir, name)
    const relPath = relPrefix ? `${relPrefix}/${name}` : name
    const st = lstatSync(fullPath)

    if (st.isSymbolicLink()) {
      fail(`symbolic links are not permitted in payload ("${relPath}")`)
    }
    if (st.isDirectory()) {
      if (!allowSubdirs) {
        fail(`unexpected nested directory "${relPath}"`)
      }
      const sub = collectFilesRecursive(fullPath, relPath, options)
      for (const [k, v] of sub) {
        manifest.set(k, v)
      }
      continue
    }
    if (!st.isFile()) {
      fail(`unsupported filesystem entry type at "${relPath}"`)
    }
    if (st.size <= 0) {
      fail(`empty (0-byte) file is not permitted in payload ("${relPath}")`)
    }
    if (requireExt && !name.endsWith(requireExt)) {
      fail(`unexpected file extension at "${relPath}" (expected *${requireExt})`)
    }

    const buf = readFileSync(fullPath)
    if (requirePngMagic) {
      if (buf.length < PNG_MAGIC.length || !buf.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC)) {
        fail(`invalid PNG header in "${relPath}"`)
      }
    }
    manifest.set(relPath, {
      relPath,
      size: buf.length,
      sha256: sha256Buffer(buf),
    })
  }

  return manifest
}

function extractHtmlAssetReferences(htmlText) {
  const tagPattern = /<(script|link)\b[^>]*>/gi
  const attrPattern = /\b(src|href)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi
  const refs = []

  let tagMatch
  while ((tagMatch = tagPattern.exec(htmlText)) !== null) {
    const tagName = tagMatch[1].toLowerCase()
    const tagText = tagMatch[0]
    attrPattern.lastIndex = 0
    let attrMatch
    while ((attrMatch = attrPattern.exec(tagText)) !== null) {
      const attrName = attrMatch[1].toLowerCase()
      const url = attrMatch[2] ?? attrMatch[3] ?? ''
      refs.push({ tagName, attrName, url })
    }
  }
  return refs
}

function validateBuildInputs(rootDir, distDir, publicDir) {
  if (!existsSync(distDir)) {
    fail(
      `dist directory does not exist at ${distDir}. Run "npm run build" in source/ first (sync-pages does not run builds).`,
    )
  }
  assertRealDirectory(distDir, 'dist directory')
  assertRealDirectory(publicDir, 'source/public directory')

  const rootReal = realpathSync(rootDir)
  const distReal = realpathSync(distDir)
  if (rootReal === distReal) {
    fail('dist directory must not equal repository root')
  }
  const relRootFromDist = relative(distReal, rootReal)
  if (relRootFromDist && !relRootFromDist.startsWith('..')) {
    fail('dist directory must not contain repository root')
  }

  // 1. Strict top-level check on dist/
  const distTop = readdirSync(distDir).sort(compareCodeUnits)
  for (const required of ALLOWLIST_TARGETS) {
    if (!distTop.includes(required)) {
      fail(`dist is incomplete; missing required top-level target "${required}" in ${distDir}`)
    }
  }
  for (const entry of distTop) {
    if (!ALLOWLIST_TARGETS.includes(entry)) {
      fail(`dist contains unexpected top-level target "${entry}" outside allowlist [${ALLOWLIST_TARGETS.join(', ')}]`)
    }
  }

  // 2. Validate dist/index.html
  const indexFullPath = join(distDir, ALLOWLIST_FILE)
  const indexStat = lstatSync(indexFullPath)
  if (indexStat.isSymbolicLink() || !indexStat.isFile()) {
    fail(`dist/${ALLOWLIST_FILE} must be a regular file`)
  }
  if (indexStat.size <= 0) {
    fail(`dist/${ALLOWLIST_FILE} is empty`)
  }
  const indexBuf = readFileSync(indexFullPath)
  const indexHtml = indexBuf.toString('utf8')
  if (!/<!doctype html>/i.test(indexHtml)) {
    fail(`dist/${ALLOWLIST_FILE} is missing <!doctype html>`)
  }
  if (!/<div\s+id=["']root["']\s*><\/div>/i.test(indexHtml)) {
    fail(`dist/${ALLOWLIST_FILE} is missing <div id="root"></div>`)
  }

  const htmlRefs = extractHtmlAssetReferences(indexHtml)
  if (htmlRefs.length === 0) {
    fail(`dist/${ALLOWLIST_FILE} contains no <script src> or <link href> asset references`)
  }

  let hasEntryJs = false
  let hasEntryCss = false
  const referencedRelPaths = new Set()

  for (const { tagName, attrName, url } of htmlRefs) {
    if (!url) {
      fail(`dist/${ALLOWLIST_FILE} has empty ${attrName} attribute on <${tagName}>`)
    }
    if (url.startsWith('/') || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(url) || url.startsWith('//')) {
      fail(
        `dist/${ALLOWLIST_FILE} contains non-relative ${attrName}="${url}" (Pages subpath "/blinklab/" requires "./assets/..." relative URLs)`,
      )
    }
    if (!url.startsWith('./assets/')) {
      fail(`dist/${ALLOWLIST_FILE} references "${url}" outside "./assets/"`)
    }
    const cleanRel = posix.normalize(url.slice(2))
    if (!cleanRel.startsWith('assets/') || cleanRel.includes('..')) {
      fail(`dist/${ALLOWLIST_FILE} contains invalid relative asset path "${url}"`)
    }
    referencedRelPaths.add(cleanRel)
    if (tagName === 'script' && cleanRel.endsWith('.js')) hasEntryJs = true
    if (tagName === 'link' && cleanRel.endsWith('.css')) hasEntryCss = true
  }

  if (!hasEntryJs) {
    fail(`dist/${ALLOWLIST_FILE} is missing a relative ./assets/*.js module script`)
  }
  if (!hasEntryCss) {
    fail(`dist/${ALLOWLIST_FILE} is missing a relative ./assets/*.css stylesheet link`)
  }

  // 3. Validate dist/assets/
  const distAssetsDir = join(distDir, 'assets')
  assertRealDirectory(distAssetsDir, 'dist/assets')
  const assetsManifest = collectFilesRecursive(distAssetsDir, 'assets', { allowSubdirs: true })
  if (assetsManifest.size === 0) {
    fail('dist/assets is empty')
  }
  for (const refPath of referencedRelPaths) {
    if (!assetsManifest.has(refPath)) {
      fail(`dist/${ALLOWLIST_FILE} references missing asset "${refPath}"`)
    }
  }

  const workerBundles = []
  const nonWorkerJsFiles = []
  for (const relPath of assetsManifest.keys()) {
    const base = posix.basename(relPath)
    if (/^worker-[A-Za-z0-9_-]+\.js$/.test(base)) {
      workerBundles.push(base)
    } else if (relPath.endsWith('.js')) {
      nonWorkerJsFiles.push(relPath)
    }
  }
  if (workerBundles.length === 0) {
    fail('dist/assets is missing the Web Worker bundle (expected worker-<hash>.js)')
  }
  const anyWorkerReferenced = workerBundles.some((workerBase) =>
    nonWorkerJsFiles.some((jsRel) =>
      readFileSync(join(distDir, jsRel), 'utf8').includes(workerBase),
    ),
  )
  if (!anyWorkerReferenced) {
    fail(
      `worker bundle (${workerBundles.join(', ')}) is not referenced by any entry JS bundle in dist/assets`,
    )
  }

  // 4. Validate analysis-screens/ and test-screens/ against source/public/
  const imageChecks = [
    { dirName: 'analysis-screens', requiredFiles: REQUIRED_ANALYSIS_SCREENS },
    { dirName: 'test-screens', requiredFiles: REQUIRED_TEST_SCREENS },
  ]

  const imageManifests = new Map()
  for (const { dirName, requiredFiles } of imageChecks) {
    const pubSubDir = join(publicDir, dirName)
    const distSubDir = join(distDir, dirName)
    assertRealDirectory(pubSubDir, `source/public/${dirName}`)
    assertRealDirectory(distSubDir, `dist/${dirName}`)

    const pubMap = collectFilesRecursive(pubSubDir, dirName, {
      allowSubdirs: false,
      requireExt: '.png',
      requirePngMagic: true,
    })
    const distMap = collectFilesRecursive(distSubDir, dirName, {
      allowSubdirs: false,
      requireExt: '.png',
      requirePngMagic: true,
    })

    for (const reqFile of requiredFiles) {
      const reqRel = `${dirName}/${reqFile}`
      if (!pubMap.has(reqRel)) {
        fail(`source/public/${dirName} is missing required baseline image "${reqFile}"`)
      }
      if (!distMap.has(reqRel)) {
        fail(`dist/${dirName} is missing required baseline image "${reqFile}"`)
      }
    }

    if (pubMap.size !== distMap.size) {
      fail(
        `dist/${dirName} (${distMap.size} files) is out of sync with source/public/${dirName} (${pubMap.size} files); re-run "npm run build"`,
      )
    }
    for (const [relPath, pubEntry] of pubMap) {
      const distEntry = distMap.get(relPath)
      if (!distEntry) {
        fail(`dist/${dirName} is missing "${relPath}" present in source/public/${dirName}; re-run "npm run build"`)
      }
      if (distEntry.sha256 !== pubEntry.sha256 || distEntry.size !== pubEntry.size) {
        fail(`dist/${relPath} differs from source/public/${relPath}; re-run "npm run build"`)
      }
    }

    imageManifests.set(dirName, distMap)
  }

  // Assemble expected source manifest in deterministic sorted key order
  const rawExpected = new Map()
  rawExpected.set(ALLOWLIST_FILE, {
    relPath: ALLOWLIST_FILE,
    size: indexBuf.length,
    sha256: sha256Buffer(indexBuf),
  })
  for (const [k, v] of assetsManifest) rawExpected.set(k, v)
  for (const dirName of ['analysis-screens', 'test-screens']) {
    for (const [k, v] of imageManifests.get(dirName)) rawExpected.set(k, v)
  }

  const sortedExpected = new Map()
  for (const key of [...rawExpected.keys()].sort(compareCodeUnits)) {
    sortedExpected.set(key, rawExpected.get(key))
  }
  return sortedExpected
}

function stageAndVerifyPayload(distDir, expectedManifest) {
  const stageDir = mkdtempSync(join(tmpdir(), 'blinklab-pages-stage-'))

  // Copy ONLY the four allowlisted paths listed in expectedManifest
  for (const relPath of expectedManifest.keys()) {
    const srcPath = join(distDir, ...relPath.split('/'))
    const dstPath = join(stageDir, ...relPath.split('/'))
    mkdirSync(dirname(dstPath), { recursive: true })
    copyFileSync(srcPath, dstPath)
  }

  // Verify staged top-level entries match ALLOWLIST_TARGETS with zero extras
  const stagedTop = readdirSync(stageDir).sort(compareCodeUnits)
  if (
    stagedTop.length !== ALLOWLIST_TARGETS.length ||
    stagedTop.some((entry, idx) => entry !== ALLOWLIST_TARGETS[idx])
  ) {
    fail(
      `staged top-level entries [${stagedTop.join(', ')}] do not match allowlist [${ALLOWLIST_TARGETS.join(', ')}]`,
    )
  }

  // Re-walk stageDir from disk and verify full manifest parity
  const stagedRaw = new Map()
  const stagedIndexBuf = readFileSync(join(stageDir, ALLOWLIST_FILE))
  stagedRaw.set(ALLOWLIST_FILE, {
    relPath: ALLOWLIST_FILE,
    size: stagedIndexBuf.length,
    sha256: sha256Buffer(stagedIndexBuf),
  })

  for (const dirName of ALLOWLIST_DIRS) {
    const subMap = collectFilesRecursive(join(stageDir, dirName), dirName, {
      allowSubdirs: dirName === 'assets',
      requireExt: dirName === 'assets' ? null : '.png',
      requirePngMagic: dirName !== 'assets',
    })
    for (const [k, v] of subMap) stagedRaw.set(k, v)
  }

  if (stagedRaw.size !== expectedManifest.size) {
    fail(`staged file count (${stagedRaw.size}) does not match expected manifest (${expectedManifest.size})`)
  }

  const stagedManifest = new Map()
  for (const key of [...expectedManifest.keys()]) {
    const expected = expectedManifest.get(key)
    const actual = stagedRaw.get(key)
    if (!actual) {
      fail(`staged manifest is missing expected file "${key}"`)
    }
    if (actual.sha256 !== expected.sha256 || actual.size !== expected.size) {
      fail(`staged file hash mismatch for "${key}"`)
    }
    stagedManifest.set(key, actual)
  }

  return { stageDir, stagedManifest }
}

function scanExistingRootAllowlist(rootDir) {
  const current = new Map()

  const indexPath = join(rootDir, ALLOWLIST_FILE)
  if (existsSync(indexPath)) {
    const st = lstatSync(indexPath)
    if (st.isSymbolicLink() || !st.isFile()) {
      fail(`existing root "${ALLOWLIST_FILE}" is not a regular file`)
    }
    const buf = readFileSync(indexPath)
    current.set(ALLOWLIST_FILE, {
      relPath: ALLOWLIST_FILE,
      size: buf.length,
      sha256: sha256Buffer(buf),
    })
  }

  function walkExistingDir(absDir, relDir) {
    const names = readdirSync(absDir).sort(compareCodeUnits)
    for (const name of names) {
      const fullPath = join(absDir, name)
      const relPath = toPosixPath(`${relDir}/${name}`)
      const st = lstatSync(fullPath)
      if (st.isSymbolicLink()) {
        fail(`existing root payload contains symbolic link "${relPath}"; refusing to mutate`)
      }
      if (st.isDirectory()) {
        walkExistingDir(fullPath, relPath)
      } else if (st.isFile()) {
        const buf = readFileSync(fullPath)
        current.set(relPath, {
          relPath,
          size: buf.length,
          sha256: sha256Buffer(buf),
        })
      } else {
        fail(`existing root payload contains unsupported entry "${relPath}"`)
      }
    }
  }

  for (const dirName of ALLOWLIST_DIRS) {
    const dirPath = join(rootDir, dirName)
    if (existsSync(dirPath)) {
      walkExistingDir(dirPath, dirName)
    }
  }

  const sorted = new Map()
  for (const key of [...current.keys()].sort(compareCodeUnits)) {
    sorted.set(key, current.get(key))
  }
  return sorted
}

function computeSyncPlan(stagedManifest, currentManifest) {
  const added = []
  const updated = []
  const removed = []
  const unchanged = []

  for (const [relPath, stagedEntry] of stagedManifest) {
    const cur = currentManifest.get(relPath)
    if (!cur) {
      added.push(relPath)
    } else if (cur.sha256 !== stagedEntry.sha256 || cur.size !== stagedEntry.size) {
      updated.push(relPath)
    } else {
      unchanged.push(relPath)
    }
  }

  for (const relPath of currentManifest.keys()) {
    if (!stagedManifest.has(relPath)) {
      removed.push(relPath)
    }
  }

  added.sort(compareCodeUnits)
  updated.sort(compareCodeUnits)
  removed.sort(compareCodeUnits)
  unchanged.sort(compareCodeUnits)

  return { added, updated, removed, unchanged }
}

function snapshotOutsideRootEntries(rootDir) {
  const allowSet = new Set(ALLOWLIST_TARGETS)
  const names = readdirSync(rootDir)
    .filter((name) => !allowSet.has(name))
    .sort(compareCodeUnits)

  const snap = new Map()
  for (const name of names) {
    const full = join(rootDir, name)
    const st = lstatSync(full, { bigint: true })
    const record = {
      name,
      isFile: st.isFile(),
      isDir: st.isDirectory(),
      isSymlink: st.isSymbolicLink(),
      ino: st.ino,
      size: st.size,
      mtimeNs: st.mtimeNs,
      sha256: st.isFile() ? sha256Buffer(readFileSync(full)) : null,
    }
    snap.set(name, record)
  }
  return snap
}

function verifyOutsideRootEntries(rootDir, beforeSnap) {
  const afterSnap = snapshotOutsideRootEntries(rootDir)
  if (afterSnap.size !== beforeSnap.size) {
    fail(
      `post-sync outside-allowlist entry count changed (${beforeSnap.size} -> ${afterSnap.size})`,
    )
  }
  for (const [name, before] of beforeSnap) {
    const after = afterSnap.get(name)
    if (!after) {
      fail(`post-sync outside-allowlist entry "${name}" disappeared`)
    }
    if (
      before.isFile !== after.isFile ||
      before.isDir !== after.isDir ||
      before.isSymlink !== after.isSymlink ||
      before.ino !== after.ino ||
      before.size !== after.size ||
      before.mtimeNs !== after.mtimeNs ||
      before.sha256 !== after.sha256
    ) {
      fail(`post-sync outside-allowlist entry "${name}" was unexpectedly modified`)
    }
  }
}

let tempCounter = 0
function writeFileAtomically(destPath, contentBuffer) {
  const parent = dirname(destPath)
  mkdirSync(parent, { recursive: true })
  tempCounter += 1
  const tmpPath = join(
    parent,
    `.${basename(destPath)}.pages-sync-${process.pid}-${tempCounter}.tmp`,
  )
  try {
    writeFileSync(tmpPath, contentBuffer)
    renameSync(tmpPath, destPath)
  } catch (err) {
    try {
      if (existsSync(tmpPath)) unlinkSync(tmpPath)
    } catch {
      // ignore cleanup failure
    }
    throw err
  }
}

function pruneEmptySubdirs(baseDir) {
  if (!existsSync(baseDir)) return
  for (const name of readdirSync(baseDir)) {
    const full = join(baseDir, name)
    const st = lstatSync(full)
    if (st.isDirectory()) {
      pruneEmptySubdirs(full)
      if (readdirSync(full).length === 0) {
        rmdirSync(full)
      }
    }
  }
}

function applySyncPlan(rootDir, stageDir, stagedManifest, plan) {
  for (const dirName of ALLOWLIST_DIRS) {
    mkdirSync(join(rootDir, dirName), { recursive: true })
  }

  const writeTargets = [...plan.added, ...plan.updated].sort(compareCodeUnits)

  // 1. Write new/updated assets and images before swapping index.html
  for (const relPath of writeTargets) {
    if (relPath === ALLOWLIST_FILE) continue
    const stagedBuf = readFileSync(join(stageDir, ...relPath.split('/')))
    const destPath = join(rootDir, ...relPath.split('/'))
    writeFileAtomically(destPath, stagedBuf)
  }

  // 2. Atomically replace root index.html if added or updated
  if (writeTargets.includes(ALLOWLIST_FILE)) {
    const stagedIndexBuf = readFileSync(join(stageDir, ALLOWLIST_FILE))
    writeFileAtomically(join(rootDir, ALLOWLIST_FILE), stagedIndexBuf)
  }

  // 3. Remove stale hashed assets and obsolete allowlisted files
  for (const relPath of plan.removed) {
    const targetPath = join(rootDir, ...relPath.split('/'))
    if (existsSync(targetPath)) {
      unlinkSync(targetPath)
    }
  }

  for (const dirName of ALLOWLIST_DIRS) {
    pruneEmptySubdirs(join(rootDir, dirName))
  }

  // 4. Verify post-sync root allowlist matches staged manifest byte-for-byte
  const postRootManifest = scanExistingRootAllowlist(rootDir)
  if (postRootManifest.size !== stagedManifest.size) {
    fail(
      `post-sync root payload count (${postRootManifest.size}) does not match staged manifest (${stagedManifest.size})`,
    )
  }
  for (const [relPath, expected] of stagedManifest) {
    const actual = postRootManifest.get(relPath)
    if (!actual) {
      fail(`post-sync verification failed: missing "${relPath}" in root`)
    }
    if (actual.sha256 !== expected.sha256 || actual.size !== expected.size) {
      fail(`post-sync verification failed: hash mismatch for "${relPath}" in root`)
    }
  }
}

export function runSyncPages(options) {
  assertInvariants()
  const { dryRun, rootDir, distDir, publicDir } = options

  validateRepoRoot(rootDir)
  const expectedManifest = validateBuildInputs(rootDir, distDir, publicDir)

  let stageDir = null
  try {
    const staged = stageAndVerifyPayload(distDir, expectedManifest)
    stageDir = staged.stageDir
    const { stagedManifest } = staged

    const currentManifest = scanExistingRootAllowlist(rootDir)
    const plan = computeSyncPlan(stagedManifest, currentManifest)

    let totalBytes = 0
    for (const entry of stagedManifest.values()) totalBytes += entry.size

    const changeCount = plan.added.length + plan.updated.length + plan.removed.length

    console.log(`[sync-pages] Mode: ${dryRun ? 'DRY-RUN (no root mutations)' : 'LIVE SYNC'}`)
    console.log(`[sync-pages] Root: ${rootDir}`)
    console.log(`[sync-pages] Dist: ${distDir}`)
    console.log(`[sync-pages] Public: ${publicDir}`)
    console.log(`[sync-pages] Allowlist: ${ALLOWLIST_TARGETS.join(', ')}`)
    console.log(
      `[sync-pages] Verified staged manifest: ${stagedManifest.size} files (${totalBytes} bytes)`,
    )
    console.log(
      `[sync-pages] Plan: +${plan.added.length} add, ~${plan.updated.length} update, -${plan.removed.length} remove, =${plan.unchanged.length} unchanged`,
    )

    for (const relPath of plan.added) {
      console.log(`  ADD    ${relPath}`)
    }
    for (const relPath of plan.updated) {
      console.log(`  UPDATE ${relPath}`)
    }
    for (const relPath of plan.removed) {
      console.log(`  REMOVE ${relPath}`)
    }

    if (dryRun) {
      console.log('[sync-pages] Dry-run complete. Repository root was not modified.')
      return { dryRun: true, stagedFiles: stagedManifest.size, totalBytes, plan }
    }

    const outsideBefore = snapshotOutsideRootEntries(rootDir)
    if (changeCount === 0) {
      verifyOutsideRootEntries(rootDir, outsideBefore)
      console.log('[sync-pages] Sync complete: already up to date (0 changes).')
      return { dryRun: false, stagedFiles: stagedManifest.size, totalBytes, plan }
    }

    applySyncPlan(rootDir, stageDir, stagedManifest, plan)
    verifyOutsideRootEntries(rootDir, outsideBefore)
    console.log(`[sync-pages] Sync complete: ${changeCount} change(s) applied and verified.`)
    return { dryRun: false, stagedFiles: stagedManifest.size, totalBytes, plan }
  } finally {
    if (stageDir && existsSync(stageDir)) {
      rmSync(stageDir, { recursive: true, force: true })
    }
  }
}

const isMainModule =
  Boolean(process.argv[1]) &&
  existsSync(process.argv[1]) &&
  realpathSync(process.argv[1]) === realpathSync(SCRIPT_PATH)

if (isMainModule) {
  try {
    const parsed = parseArgs(process.argv.slice(2))
    if (parsed.help) {
      printUsage()
      process.exit(0)
    }
    runSyncPages(parsed)
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err))
    process.exit(1)
  }
}
