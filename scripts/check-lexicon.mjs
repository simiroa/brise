// Lexicon gate for Second Brain natural-language actions (PLAN 2026-11-13 §1.7, §6 W1).
// Checks:
// 1. Locale key parity across specs/brain/lexicon/{ko,en,fr}.yaml
// 2. No canonical/stem/synonym/ambiguous_synonym/split-phrase collides across two verbs
// 3. No ambiguous_verbs entry appears in any verb's dictionary forms
// 4. Condition phrases (`conds`): the FIRST entry of each list is the on-screen sentence and must equal the
//    i18n string (`roles.cs_*` · `cf_*` · `cs_from_*` · `cs_unit_*` · `ct_*` in src/i18n/<locale>/roles.json) —
//    the parser reads exactly what condModel.ts writes. Pattern keys = every `cs_*` sentence key; placeholders are known.

import fs from 'node:fs'
import path from 'node:path'
import yaml from 'yaml'

const LEXICON_DIR = path.resolve('specs/brain/lexicon')
const LOCALES = ['ko', 'en', 'fr']
// Maps whose keys are locale-specific words rather than structural schema keys.
const FREE_KEY_PATHS = new Set([
  'assumed.times',
  'assumed.schedules',
  'notify.unsupported_hints',
])

function collectStructuralKeys(obj, prefix = '', out = []) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return out
  const keys = Object.keys(obj).sort()
  for (const k of keys) {
    const full = prefix ? `${prefix}.${k}` : k
    out.push(full)
    if (!FREE_KEY_PATHS.has(full)) {
      collectStructuralKeys(obj[k], full, out)
    }
  }
  return out
}

function normalizeForm(s) {
  return String(s).trim().replace(/\s+/g, ' ').toLowerCase()
}

function deriveKoreanStems(word) {
  const forms = new Set([normalizeForm(word)])
  if (word.endsWith('한다')) {
    forms.add(normalizeForm(word.slice(0, -2) + '하'))
  } else if (word.endsWith('는다')) {
    forms.add(normalizeForm(word.slice(0, -2)))
  }
  return [...forms]
}

const lexicons = new Map()
let failed = false

function fail(msg) {
  console.error(`FAIL [lexicon]: ${msg}`)
  failed = true
}

for (const locale of LOCALES) {
  const filePath = path.join(LEXICON_DIR, `${locale}.yaml`)
  if (!fs.existsSync(filePath)) {
    fail(`missing lexicon file: ${filePath}`)
    continue
  }
  const raw = fs.readFileSync(filePath, 'utf8')
  const parsed = yaml.parse(raw)
  if (!parsed || typeof parsed !== 'object') {
    fail(`${locale}.yaml did not parse to an object`)
    continue
  }
  if (parsed.locale !== locale) {
    fail(`${locale}.yaml has mismatched locale="${parsed.locale}"`)
  }
  lexicons.set(locale, parsed)
}

if (lexicons.size === LOCALES.length) {
  const baseLocale = 'ko'
  const baseLex = lexicons.get(baseLocale)
  const baseKeys = collectStructuralKeys(baseLex)

  for (const locale of LOCALES) {
    const lex = lexicons.get(locale)
    if (locale !== baseLocale) {
      const keys = collectStructuralKeys(lex)
      const missing = baseKeys.filter((k) => !keys.includes(k))
      const extra = keys.filter((k) => !baseKeys.includes(k))
      if (missing.length > 0) {
        fail(`${locale}.yaml missing keys vs ${baseLocale}.yaml: ${missing.join(', ')}`)
      }
      if (extra.length > 0) {
        fail(`${locale}.yaml has extra keys vs ${baseLocale}.yaml: ${extra.join(', ')}`)
      }

      // Check verb kind and wiki_mode parity
      for (const [verbId, baseVerb] of Object.entries(baseLex.verbs || {})) {
        const targetVerb = lex.verbs?.[verbId]
        if (!targetVerb) continue
        if (targetVerb.kind !== baseVerb.kind || targetVerb.wiki_mode !== baseVerb.wiki_mode) {
          fail(
            `${locale}.yaml verb "${verbId}" metadata (${targetVerb.kind}/${targetVerb.wiki_mode}) != ${baseLocale}.yaml (${baseVerb.kind}/${baseVerb.wiki_mode})`
          )
        }
      }
    }

    // Check non-empty free-key maps
    for (const freePath of FREE_KEY_PATHS) {
      const val = freePath.split('.').reduce((acc, k) => acc?.[k], lex)
      if (!val || typeof val !== 'object' || Object.keys(val).length === 0) {
        fail(`${locale}.yaml "${freePath}" must be a non-empty map`)
      }
    }

    // Check ambiguous verbs exclusion & cross-verb synonym collision
    const ambiguousSet = new Set()
    for (const amb of lex.ambiguous_verbs || []) {
      for (const f of locale === 'ko' ? deriveKoreanStems(amb) : [normalizeForm(amb)]) {
        ambiguousSet.add(f)
      }
    }

    const formOwner = new Map()
    for (const [verbId, verb] of Object.entries(lex.verbs || {})) {
      const verbForms = new Set()
      if (verb.canonical) verbForms.add(normalizeForm(verb.canonical))
      for (const st of verb.stems || []) verbForms.add(normalizeForm(st))
      for (const syn of verb.synonyms || []) verbForms.add(normalizeForm(syn))
      for (const ctxSyn of verb.contextual_synonyms || []) verbForms.add(normalizeForm(ctxSyn))
      for (const ambSyn of verb.ambiguous_synonyms || []) {
        if (ambSyn?.form) verbForms.add(normalizeForm(ambSyn.form))
      }
      for (const prefix of verb.split_prefixes || []) {
        for (const head of verb.split_heads || []) {
          verbForms.add(normalizeForm(`${prefix} ${head}`))
        }
      }

      for (const form of verbForms) {
        if (ambiguousSet.has(form)) {
          fail(
            `${locale}.yaml verb "${verbId}" contains ambiguous verb form "${form}"`
          )
        }
        const prev = formOwner.get(form)
        if (prev && prev !== verbId) {
          fail(
            `${locale}.yaml form "${form}" collides between verbs "${prev}" and "${verbId}"`
          )
        } else {
          formOwner.set(form, verbId)
        }
      }
    }
  }
}

// 4. Condition phrases ↔ i18n condition sentences
const COND_PLACEHOLDERS = new Set(['field', 'ref', 'amount', 'n', 'value', 'status', 'what'])
for (const [locale, lex] of lexicons) {
  const rolesPath = path.resolve(`src/i18n/${locale}/roles.json`)
  const roles = JSON.parse(fs.readFileSync(rolesPath, 'utf8'))
  const conds = lex.conds
  if (!conds) {
    fail(`${locale}.yaml is missing "conds"`)
    continue
  }
  const sentenceKeys = Object.keys(roles)
    .filter((k) => k.startsWith('cs_') && !k.startsWith('cs_from_') && !k.startsWith('cs_unit_'))
    .map((k) => k.slice(3))
    .sort()
  const patternKeys = Object.keys(conds.patterns || {}).sort()
  if (JSON.stringify(sentenceKeys) !== JSON.stringify(patternKeys)) {
    fail(`${locale}.yaml conds.patterns keys [${patternKeys}] != roles.json cs_* keys [${sentenceKeys}]`)
  }
  const lists = [
    ['patterns', (k) => `cs_${k}`],
    ['fields', (k) => `cf_${k}`],
    ['refs', (k) => `cs_from_${k}`],
    ['units', (k) => `cs_unit_${k}`],
    ['types', (k) => `ct_${k}`],
  ]
  for (const [list, i18nKey] of lists) {
    for (const [k, forms] of Object.entries(conds[list] || {})) {
      if (!Array.isArray(forms) || forms.length === 0) {
        fail(`${locale}.yaml conds.${list}.${k} must be a non-empty list`)
        continue
      }
      if (roles[i18nKey(k)] !== forms[0]) {
        fail(`${locale}.yaml conds.${list}.${k}[0] "${forms[0]}" != roles.${i18nKey(k)} "${roles[i18nKey(k)]}"`)
      }
      for (const f of forms) {
        for (const m of String(f).matchAll(/\{\{(\w+)\}\}/g)) {
          if (!COND_PLACEHOLDERS.has(m[1])) fail(`${locale}.yaml conds.${list}.${k} uses unknown placeholder {{${m[1]}}}`)
        }
      }
    }
  }
}

if (failed) {
  process.exit(1)
}
console.log(
  `OK: ${LOCALES.length} brain lexicon files (${LOCALES.join(', ')}) verified for key parity, non-collision, ambiguous-verb exclusion, and condition-sentence parity with i18n`
)
