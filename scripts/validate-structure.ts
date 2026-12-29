/**
 * Structural validation for the vault-onboarding skill.
 *
 * Checks the invariants that keep SKILL.md, references/, and assets/ coherent:
 * frontmatter keys, {{MARKER}} well-formedness, conditional-block nesting,
 * internal path resolution, variable-table/usage agreement, and asset counts.
 * Exits non-zero with a list of failures; prints PASS per check otherwise.
 *
 * Erasable TypeScript only — runs directly under Node 24+ (native type
 * stripping), bun, or tsx with no dependencies and no build step.
 */

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs"
import { dirname, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const SKILL_DIR = join(ROOT, "skills", "vault-onboarding")
const errors: string[] = []

const check = (label: string, ok: boolean, detail?: string): void => {
  if (ok) {
    console.log(`PASS  ${label}`)
    return
  }

  const failure = detail ? `${label}: ${detail}` : label
  errors.push(failure)
  console.log(`FAIL  ${failure}`)
}

const mdFilesUnder = (dir: string): string[] => {
  const found: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)

    if (entry.isDirectory()) found.push(...mdFilesUnder(full))
    else if (entry.name.endsWith(".md")) found.push(full)
  }
  return found.toSorted()
}

const read = (path: string): string => readFileSync(path, "utf8")
const rel = (path: string): string => relative(ROOT, path)
const isFile = (path: string): boolean => existsSync(path) && statSync(path).isFile()

const assetFiles = mdFilesUnder(join(SKILL_DIR, "assets"))

// 1. SKILL.md frontmatter carries the Agent Skills required keys.
// Matches the leading pair of --- fences; group 1 captures the YAML between them.
const FRONTMATTER_BLOCK = /^---\n([\s\S]*?)\n---\n/
// Each matches its key at the start of a frontmatter line.
const NAME_KEY = /^name:/m
const DESCRIPTION_KEY = /^description:/m
const findFrontmatterProblem = (text: string): string | undefined => {
  const block = text.match(FRONTMATTER_BLOCK)

  if (!block) return "no frontmatter block"
  if (!NAME_KEY.test(block[1])) return "no `name:` key"
  if (!DESCRIPTION_KEY.test(block[1])) return "no `description:` key"
  return undefined
}
const skillText = read(join(SKILL_DIR, "SKILL.md"))
const frontmatterProblem = findFrontmatterProblem(skillText)
check("SKILL.md frontmatter has name + description", !frontmatterProblem, frontmatterProblem)

// 2. Markers are well formed when every line's {{ and }} counts agree.
const occurrences = (text: string, token: string): number => text.split(token).length - 1
for (const path of [...assetFiles, join(SKILL_DIR, "SKILL.md")]) {
  const badLines = read(path)
    .split("\n")
    .flatMap((line, index) => {
      return occurrences(line, "{{") !== occurrences(line, "}}") ? [String(index + 1)] : []
    })
  check(
    `balanced marker braces: ${rel(path)}`,
    badLines.length === 0,
    `unbalanced {{ }} on line(s) ${badLines.join(", ")}`,
  )
}

// 3. Conditionals nest correctly when {{#IF_X}} or {{^IF_X}} opens a block and
//    {{/IF_X}} closes the innermost open block of the same name (block and
//    inline forms alike).
const CONDITIONAL = /\{\{([#^/])(IF_[A-Z0-9_]+)\}\}/g
for (const path of assetFiles) {
  const stack: Array<{ name: string; line: number }> = []
  // The first mismatch stops the scan, so the loop threads it through this variable.
  let problem: string | null = null
  const lines = read(path).split("\n")
  outer: for (const [index, line] of lines.entries()) {
    for (const match of line.matchAll(CONDITIONAL)) {
      const kind = match[1]
      const name = match[2]

      if (kind === "#" || kind === "^") {
        stack.push({ name, line: index + 1 })
      } else if (stack.pop()?.name !== name) {
        problem = `line ${index + 1}: {{/${name}}} has no matching open`
        break outer
      }
    }
  }
  const unclosed = stack.at(-1)

  if (problem === null && unclosed) {
    problem = `unclosed ${unclosed.name} opened on line ${unclosed.line}`
  }
  if (problem === null) {
    check(`conditional nesting: ${rel(path)}`, true)
  } else {
    check(`conditional nesting: ${rel(path)}`, false, problem)
  }
}

// 4. Internal path references in SKILL.md and references/ resolve on disk.
const PATH_REF = /`((?:references|assets)\/[A-Za-z0-9_\-./]+\.md)`/g
for (const path of [join(SKILL_DIR, "SKILL.md"), ...mdFilesUnder(join(SKILL_DIR, "references"))]) {
  const refs = [...read(path).matchAll(PATH_REF)].map((match) => match[1])
  const missing = [...new Set(refs.filter((ref) => !isFile(join(SKILL_DIR, ref))))].toSorted()
  check(
    `internal paths resolve: ${rel(path)}`,
    missing.length === 0,
    `dead reference(s): ${missing.join(", ")}`,
  )
}

// 5. Variable Reference table matches actual {{VAR}} usage in assets, both ways.
// Matches a Variable Reference table row; group 1 captures the documented name.
const DOCUMENTED_VARIABLE_ROW = /^\| `\{\{([A-Z][A-Z0-9_]*)\}\}`/gm
// Matches a {{VARIABLE}} marker in an asset; group 1 captures the name, conditionals included.
const VARIABLE_MARKER = /\{\{([A-Z][A-Z0-9_]*)\}\}/g
const documented = new Set(
  [...skillText.matchAll(DOCUMENTED_VARIABLE_ROW)].map((match) => match[1]),
)
const used = new Set<string>()
for (const path of assetFiles) {
  for (const match of read(path).matchAll(VARIABLE_MARKER)) {
    if (!match[1].startsWith("IF_")) used.add(match[1])
  }
}
const usedNotDocumented = [...used].filter((name) => !documented.has(name)).toSorted()
const documentedNotUsed = [...documented].filter((name) => !used.has(name)).toSorted()
check(
  "variable table covers all used variables",
  usedNotDocumented.length === 0,
  `used but undocumented: ${usedNotDocumented.join(", ")}`,
)
check(
  "variable table lists no unused variables",
  documentedNotUsed.length === 0,
  `documented but unused: ${documentedNotUsed.join(", ")}`,
)

// 6. Asset inventory matches the structure AGENTS.md and SKILL.md advertise.
const EXPECTED_COUNTS: Record<string, number> = {
  "assets/templates/memory": 5,
  "assets/templates/instructions": 8,
  "assets/skills": 4,
}
for (const [folder, expected] of Object.entries(EXPECTED_COUNTS)) {
  const actual = readdirSync(join(SKILL_DIR, folder)).filter((name) => name.endsWith(".md")).length
  check(`${folder} holds ${expected} files`, actual === expected, `found ${actual}`)
}
for (const single of [
  "assets/templates/protocol.md",
  "assets/templates/tasks-board.md",
  "assets/templates/onboarding-progress.md",
]) {
  check(`${single} exists`, isFile(join(SKILL_DIR, single)), "missing")
}

// 7. Heading cross-references resolve when a quoted heading name paired with a
//    backtick-quoted reference-file path names an actual heading in the target
//    file. This catches heading renames that silently break navigation aids.
// Matches a quoted heading before its file, as in "Heading" in `references/file.md`;
// group 1 captures the heading and group 2 the file.
const HEADING_XREF_A = /"([^"]+)"\s+(?:section\s+of|in)\s+`(references\/[A-Za-z0-9_\-./]+\.md)`/g
// Matches a quoted heading after its file, as in `references/file.md` → "Heading";
// group 1 captures the file and group 2 the heading.
const HEADING_XREF_B = /`(references\/[A-Za-z0-9_\-./]+\.md)`\s*→\s*"([^"]+)"/g
// Matches an unquoted Title-Case heading named as a table, section, walkthrough or
// list of the file, e.g. "per the Skill Placement table in `references/generated-skills-guide.md`".
const HEADING_XREF_C =
  /\b([A-Z][A-Za-z0-9'&-]*(?:\s+[A-Z][A-Za-z0-9'&-]*)*)\s+(?:table|section|walkthrough|list)\s+(?:in|of)\s+`(references\/[A-Za-z0-9_\-./]+\.md)`/g
// Matches a markdown heading's leading hashes and the whitespace after them.
const HEADING_PREFIX = /^#{1,6}\s+/
const xrefFiles = [join(SKILL_DIR, "SKILL.md"), ...mdFilesUnder(join(SKILL_DIR, "references"))]
for (const path of xrefFiles) {
  // Collapse line continuations so multi-line references match.
  const text = read(path).replace(/\s+/g, " ")
  const mismatches: string[] = []
  const checkXref = (rawHeading: string, refFile: string): void => {
    const heading = rawHeading.replace(/\s+/g, " ").trim()
    const targetPath = join(SKILL_DIR, refFile)

    if (!isFile(targetPath)) return // already caught by check 4
    const headings = read(targetPath)
      .split("\n")
      .filter((line) => HEADING_PREFIX.test(line))
      .map((line) => line.replace(HEADING_PREFIX, "").trim())
    if (!headings.includes(heading)) {
      mismatches.push(`"${heading}" not found in ${refFile}`)
    }
  }
  for (const match of text.matchAll(new RegExp(HEADING_XREF_A))) {
    checkXref(match[1], match[2])
  }
  for (const match of text.matchAll(new RegExp(HEADING_XREF_B))) {
    checkXref(match[2], match[1])
  }
  // A "The" that opens the sentence is prose, so it is cut before the heading is looked up.
  for (const match of text.matchAll(new RegExp(HEADING_XREF_C))) {
    checkXref(match[1].replace(/^The\s+/, ""), match[2])
  }
  check(
    `heading cross-refs resolve: ${rel(path)}`,
    mismatches.length === 0,
    mismatches.join("; "),
  )
}

// 8. Template filenames in SKILL.md's client-mapping table resolve to actual
//    files in assets/templates/instructions/, and every instruction template on
//    disk is referenced by the table.  Catches renames that silently break the
//    Phase 7 mapping without changing the overall folder count.
const INSTRUCTION_DIR = join(SKILL_DIR, "assets", "templates", "instructions")
const onDisk = new Set(readdirSync(INSTRUCTION_DIR).filter((name) => name.endsWith(".md")))
// Matches a backtick-quoted Markdown file name; group 1 captures the name.
const TEMPLATE_NAME = /`([A-Za-z0-9_-]+\.md)`/g
// Matches the Phase 7 client-mapping table from its intro sentence through the
// header and separator rows; group 1 captures the body rows up to the next blank
// line or prose line.
const CLIENT_TEMPLATE_TABLE =
  /Read the appropriate template from `assets\/templates\/instructions\/`:\s*\n\n\|[^\n]+\n\|[^\n]+\n([\s\S]*?)(?:\n\n|\n(?=[A-Z*#]))/
const tableSection = skillText.match(CLIENT_TEMPLATE_TABLE)
const inTable = new Set<string>()

if (tableSection) {
  for (const row of tableSection[1].split("\n").filter((line) => line.startsWith("|"))) {
    // Split on | and take the Template column (index 2: empty, Client, Template, ...)
    const templateCol = row.split("|")[2]

    if (!templateCol) continue
    for (const match of templateCol.matchAll(TEMPLATE_NAME)) {
      inTable.add(match[1])
    }
  }
}
const onDiskNotInTable = [...onDisk].filter((name) => !inTable.has(name)).toSorted()
const inTableNotOnDisk = [...inTable].filter((name) => !onDisk.has(name)).toSorted()
check(
  "instruction template table lists all files on disk",
  onDiskNotInTable.length === 0,
  `on disk but not in table: ${onDiskNotInTable.join(", ")}`,
)
check(
  "instruction template table lists no missing files",
  inTableNotOnDisk.length === 0,
  `in table but not on disk: ${inTableNotOnDisk.join(", ")}`,
)

if (errors.length > 0) {
  console.log(`\n${errors.length} check(s) failed`)
  process.exit(1)
}
console.log("\nAll structural checks passed")
