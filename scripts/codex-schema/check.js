/**
 * Codex app server schema check.
 * @file Find the method, property and enum names in sample app server messages that the protocol schema doesn't define at the sample's own path.
 */

/**
 * One app server message to compare with the schema.
 * @typedef {import('../../test/support/codex-samples.js').CodexSample} CodexSample
 */

/**
 * The methods to look for in the schema, apart from the samples' own.
 * @typedef {object} CheckedMethods
 * @property {readonly string[]} [requests] - Methods the client sends as requests.
 * @property {readonly string[]} [notifications] - Methods the server sends as notifications.
 * @property {readonly string[]} [clientNotifications] - Methods the client sends as notifications.
 */

/**
 * The schema that allows any value, which a missing or `true` schema means.
 * @type {object}
 */
const anyValue = Object.freeze({})

/**
 * Find the schema a local `$ref` such as `#/definitions/v2/Thread` points at.
 * @param {object} root - The whole schema.
 * @param {string} ref - The reference.
 * @returns {object | undefined} The schema it points at, or undefined when there's none.
 */
function resolveRef(root, ref) {
  if (typeof ref !== 'string' || !ref.startsWith('#/')) return undefined

  /** The schema reached so far. */
  let node = root

  for (const part of ref.slice(2).split('/')) {
    node = node && typeof node === 'object' ? node[part.replaceAll('~1', '/').replaceAll('~0', '~')] : undefined
  }

  return node && typeof node === 'object' ? node : undefined
}

/**
 * Combine two schemas that both apply, as `allOf` asks: their properties together, and the values
 * both enums allow.
 * @param {object} first - One schema.
 * @param {object} second - The other.
 * @returns {object} The combined schema.
 */
function mergeSchemas(first, second) {
  /** The combined schema, before its properties and enum. */
  const merged = { ...first, ...second }

  if (first.properties || second.properties) {
    merged.properties = { ...first.properties }

    for (const [key, schema] of Object.entries(second.properties ?? {})) {
      merged.properties[key] = key in merged.properties ? { allOf: [merged.properties[key], schema] } : schema
    }
  }

  if (first.enum && second.enum) merged.enum = first.enum.filter(value => second.enum.includes(value))

  return merged
}

/**
 * Turn a schema into the plain schemas a value can match one of, following `$ref` and spreading
 * `anyOf` and `oneOf` into their choices and `allOf` into combinations.
 * @param {object} root - The whole schema.
 * @param {unknown} schema - The schema.
 * @param {number} [depth] - How many references were followed to reach it, which stops a loop.
 * @returns {object[]} The choices, none of which holds `$ref`, `anyOf`, `oneOf` or `allOf`.
 * @throws {Error} When a reference names nothing in the schema, or references nest too deeply.
 */
function expandSchema(root, schema, depth = 0) {
  if (depth > 64) throw new Error('The schema\'s references nest too deeply.')

  if (!schema || typeof schema !== 'object') return [anyValue]

  if (schema.$ref) {
    /** The schema the reference points at. */
    const target = resolveRef(root, schema.$ref)

    if (!target) throw new Error(`The schema's reference ${schema.$ref} names nothing.`)

    return expandSchema(root, target, depth + 1)
  }

  /** The schema's choices and parts, and the rest of it. */
  const { anyOf, oneOf, allOf, ...own } = schema

  if (anyOf || oneOf) return [...(anyOf ?? []), ...(oneOf ?? [])].flatMap(choice => expandSchema(root, allOf ? { ...choice, allOf } : choice, depth + 1))

  if (allOf) {
    return allOf
      .map(part => expandSchema(root, part, depth + 1))
      .reduce((combinations, choices) => combinations.flatMap(combination => choices.map(choice => mergeSchemas(combination, choice))), [own])
  }

  return [own]
}

/**
 * Name the JSON kind of a value, as a schema's `type` does.
 * @param {unknown} value - The value.
 * @returns {string} `null`, `array`, `object`, `integer`, `number`, `string` or `boolean`.
 */
function kindOf(value) {
  if (value === null) return 'null'

  if (Array.isArray(value)) return 'array'

  if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number'

  return typeof value
}

/**
 * Whether a plain schema's `type` allows a value's kind. An integer counts as a number.
 * @param {object} schema - The plain schema.
 * @param {unknown} value - The value.
 * @returns {boolean} True when the schema names no type or names the value's kind.
 */
function allowsKind(schema, value) {
  if (schema.type === undefined) return true

  /** The types the schema names, and the value's kind. */
  const types = [schema.type].flat()
  const kind = kindOf(value)

  return types.includes(kind) || (kind === 'integer' && types.includes('number'))
}

/**
 * Find the names in a value that one plain schema doesn't define.
 * @param {object} root - The whole schema.
 * @param {object} schema - The plain schema.
 * @param {unknown} value - The value.
 * @param {string} at - Where the value is, such as `result.rateLimits`.
 * @returns {string[] | null} The paths of the names it doesn't define, or null when it doesn't allow the value's kind at all.
 */
function findMissingInChoice(root, schema, value, at) {
  if (!allowsKind(schema, value)) return null

  /** The values the schema allows, when it names them. */
  const allowed = schema.enum ?? ('const' in schema ? [schema.const] : null)

  if (allowed && !allowed.some(option => JSON.stringify(option) === JSON.stringify(value))) return [`${at} = ${JSON.stringify(value)}`]

  if (Array.isArray(value)) return schema.items ? value.flatMap((item, index) => findMissingNames(root, schema.items, item, `${at}[${index}]`)) : []

  if (kindOf(value) !== 'object' || (!schema.properties && schema.additionalProperties === undefined)) return []

  return Object.entries(value).flatMap(([key, child]) => {
    /** Where the property is. */
    const childAt = at ? `${at}.${key}` : key

    if (schema.properties && Object.hasOwn(schema.properties, key)) return findMissingNames(root, schema.properties[key], child, childAt)

    if (schema.additionalProperties && typeof schema.additionalProperties === 'object') return findMissingNames(root, schema.additionalProperties, child, childAt)

    return schema.additionalProperties === true ? [] : [childAt]
  })
}

/**
 * Find the property names and enum values in a value that the schema doesn't define at the value's
 * own path. Where the schema offers choices, the one that defines the most names is judged.
 * @param {object} root - The whole schema.
 * @param {unknown} schema - The schema for the value.
 * @param {unknown} value - The value.
 * @param {string} at - Where the value is, such as `result.rateLimits`.
 * @returns {string[]} The paths of the names the schema doesn't define, with `= value` added for an enum value.
 */
function findMissingNames(root, schema, value, at) {
  /** The fewest missing names any choice gives so far. */
  let best = null

  for (const choice of expandSchema(root, schema)) {
    /** What this choice leaves undefined. */
    const missing = findMissingInChoice(root, choice, value, at)

    if (missing && (!best || missing.length < best.length)) best = missing

    if (best?.length === 0) break
  }

  return best ?? [`${at || 'the value'} (a ${kindOf(value)}, which the schema doesn't allow there)`]
}

/**
 * Find one method's branch in a union of messages, such as the schema's `ClientRequest`.
 * @param {object} root - The whole schema.
 * @param {string} union - The union's name under `definitions`.
 * @param {string} method - The method.
 * @returns {object | undefined} The branch, or undefined when the union doesn't name the method.
 */
function findBranch(root, union, method) {
  return expandSchema(root, root.definitions?.[union]).find(branch => {
    /** The branch's method schema. */
    const methodSchema = branch.properties?.method

    return methodSchema && (methodSchema.enum?.includes(method) || methodSchema.const === method)
  })
}

/**
 * Find the reference a request's parameters schema names, looking inside a choice with null.
 * @param {unknown} schema - The parameters schema.
 * @returns {string | undefined} The reference, such as `#/definitions/v2/ThreadReadParams`.
 */
function paramsRef(schema) {
  if (!schema || typeof schema !== 'object') return undefined

  if (typeof schema.$ref === 'string') return schema.$ref

  return [...(schema.anyOf ?? []), ...(schema.oneOf ?? []), ...(schema.allOf ?? [])].map(paramsRef).find(Boolean)
}

/**
 * Find the schema to compare a sample's checked part with: a request's or notification's `params`,
 * or a reply's `result`. A reply's type is named like its request's parameters, with `Response` in
 * place of `Params`.
 * @param {object} root - The whole schema.
 * @param {CodexSample} sample - The sample.
 * @returns {{ part: 'params' | 'result', schema: object } | { missing: string }} The schema, or what the schema lacks.
 */
function findSampleSchema(root, sample) {
  /** The method the sample is or answers. */
  const method = sample.answers ?? sample.message.method

  /** The union the method belongs to. */
  const union = sample.answers || sample.message.id !== undefined
    ? 'ClientRequest'
    : (sample.from === 'client' ? 'ClientNotification' : 'ServerNotification')

  /** The method's branch. */
  const branch = findBranch(root, union, method)

  if (!branch) return { missing: `${method} (not in ${union})` }

  /** The branch's parameters schema. */
  const params = branch.properties?.params

  if (!sample.answers) return { part: 'params', schema: params ?? { properties: {} } }

  /** The reference to the request's parameters type, and the reply type named like it. */
  const ref = paramsRef(params)
  const responseRef = ref?.endsWith('Params') ? `${ref.slice(0, -'Params'.length)}Response` : undefined
  const response = responseRef && resolveRef(root, responseRef)

  if (!response) return { missing: `${method} answer (no ${responseRef?.split('/').at(-1) ?? 'answer type'} in the schema)` }

  return { part: 'result', schema: response }
}

/**
 * Find every method, property and enum value in the samples, and every method in the lists, that
 * the schema doesn't define where the sample uses it. Each sample's `params` or `result` is walked
 * from its method's own type, so a name defined only in another type doesn't count.
 * @param {object} root - The whole schema, such as `codex_app_server_protocol.schemas.json`.
 * @param {readonly CodexSample[]} samples - The sample messages.
 * @param {CheckedMethods} [methods] - Methods to look for besides the samples' own.
 * @returns {string[]} What's missing, each as `sample: path`, or empty when the schema defines everything.
 * @throws {Error} When the schema isn't an object with `definitions`, or a reference in it names nothing.
 */
function findMissing(root, samples, { requests = [], notifications = [], clientNotifications = [] } = {}) {
  if (!root || typeof root !== 'object' || !root.definitions || typeof root.definitions !== 'object') throw new Error('The schema has no definitions.')

  /** What's missing so far. */
  const missing = []

  for (const [union, list] of [['ClientRequest', requests], ['ServerNotification', notifications], ['ClientNotification', clientNotifications]]) {
    for (const method of list) {
      if (!findBranch(root, union, method)) missing.push(`${method}: not in ${union}`)
    }
  }

  for (const sample of samples) {
    /** The schema for the sample's checked part. */
    const found = findSampleSchema(root, sample)

    if ('missing' in found) {
      missing.push(`${sample.name}: ${found.missing}`)
      continue
    }

    /** The part's value: a missing `params` counts as none. */
    const value = sample.message[found.part] ?? (found.part === 'params' ? {} : undefined)
    missing.push(...findMissingNames(root, found.schema, value, found.part).map(name => `${sample.name}: ${name}`))
  }

  return [...new Set(missing)]
}

export { findMissing, findMissingNames }
