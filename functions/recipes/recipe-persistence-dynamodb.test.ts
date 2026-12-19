import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { RECIPES_TABLE_SCHEMA } from './recipe-persistence-dynamodb'

const RECIPES_TF = join(__dirname, '../../terraform/prod/recipes.tf')

function block(source: string, header: RegExp): string {
  const start = source.search(header)
  if (start < 0) throw new Error(`No block matching ${header}`)
  let depth = 0
  for (let i = source.indexOf('{', start); i < source.length; i++) {
    if (source[i] === '{') depth++
    if (source[i] === '}' && --depth === 0) return source.slice(start, i + 1)
  }
  throw new Error(`Unterminated block matching ${header}`)
}

function nestedBlocks(source: string, name: string): string[] {
  const found: string[] = []
  let rest = source
  const header = new RegExp(`\\n\\s*${name}\\s*\\{`)
  while (header.test(rest)) {
    const inner = block(rest, header)
    found.push(inner)
    rest = rest.slice(rest.indexOf(inner) + inner.length)
  }
  return found
}

const attribute = (source: string, name: string): string | undefined =>
  source.match(new RegExp(`${name}\\s*=\\s*"([^"]+)"`))?.[1]

function terraformIndexes() {
  const table = block(readFileSync(RECIPES_TF, 'utf8'), /resource "aws_dynamodb_table" "recipes"/)
  return {
    hashKey: attribute(table, 'hash_key'),
    indexes: nestedBlocks(table, 'global_secondary_index').map((index) => {
      const keys = nestedBlocks(index, 'key_schema')
      const keyOf = (type: string) => keys.find((key) => attribute(key, 'key_type') === type)
      const rangeKey = keyOf('RANGE')
      return {
        name: attribute(index, 'name'),
        hashKey: attribute(keyOf('HASH') ?? '', 'attribute_name'),
        ...(rangeKey ? { rangeKey: attribute(rangeKey, 'attribute_name') } : {}),
        projection: attribute(index, 'projection_type'),
      }
    }),
  }
}

const byName = (a: { name?: string }, b: { name?: string }) => (a.name ?? '').localeCompare(b.name ?? '')

describe('RECIPES_TABLE_SCHEMA', () => {
  it("matches the recipes table's key and indexes in Terraform", () => {
    const terraform = terraformIndexes()

    expect(terraform.indexes).toHaveLength(3)
    expect({ hashKey: RECIPES_TABLE_SCHEMA.hashKey, indexes: Object.values(RECIPES_TABLE_SCHEMA.indexes).sort(byName) }).toEqual({
      hashKey: terraform.hashKey,
      indexes: terraform.indexes.sort(byName),
    })
  })
})
