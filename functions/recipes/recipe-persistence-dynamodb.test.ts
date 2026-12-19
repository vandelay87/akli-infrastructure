import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DynamoDBClient } from '@aws-sdk/client-dynamodb'
import { DeleteObjectsCommand, ListObjectsV2Command, S3Client, type PutObjectCommand } from '@aws-sdk/client-s3'
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import { mockClient } from 'aws-sdk-client-mock'
import { coverImageOf, stepImageOf } from './recipe-image'
import { createDynamoRecipePersistence, RECIPES_TABLE_SCHEMA } from './recipe-persistence-dynamodb'

jest.mock('@aws-sdk/s3-request-presigner', () => ({ getSignedUrl: jest.fn().mockResolvedValue('https://signed.example/upload') }))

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

describe('removing the images of a slug', () => {
  const s3Mock = mockClient(S3Client)

  beforeEach(() => s3Mock.reset())
  afterAll(() => s3Mock.restore())

  const keys = (prefix: string, count: number, from = 0) =>
    Array.from({ length: count }, (_, index) => ({ Key: `${prefix}object-${from + index}` }))

  function persistence() {
    return createDynamoRecipePersistence({
      client: DynamoDBDocumentClient.from(new DynamoDBClient({ region: 'eu-west-2' })),
      s3: new S3Client({ region: 'eu-west-2' }),
      tableName: 'recipes',
      bucketName: 'recipe-images',
    })
  }

  it('deletes every processed and uploaded object, paging past 1,000', async () => {
    s3Mock
      .on(ListObjectsV2Command, { Prefix: 'recipes/lamb-ragu/' })
      .resolvesOnce({ Contents: keys('recipes/lamb-ragu/', 1000), NextContinuationToken: 'page-2' })
      .resolvesOnce({ Contents: keys('recipes/lamb-ragu/', 3, 1000) })
    s3Mock.on(ListObjectsV2Command, { Prefix: 'uploads/recipes/lamb-ragu/' }).resolves({ Contents: keys('uploads/recipes/lamb-ragu/', 2) })
    s3Mock.on(DeleteObjectsCommand).resolves({})

    await persistence().removeImagesOf('lamb-ragu')

    const deleted = s3Mock.commandCalls(DeleteObjectsCommand).flatMap((call) => {
      expect(call.args[0].input.Bucket).toBe('recipe-images')
      return call.args[0].input.Delete?.Objects?.map((object) => object.Key) ?? []
    })
    expect(deleted).toHaveLength(1005)
    expect(new Set(deleted).size).toBe(1005)
    expect(deleted).toContain('recipes/lamb-ragu/object-1002')
    expect(deleted).toContain('uploads/recipes/lamb-ragu/object-1')
    expect(s3Mock.commandCalls(ListObjectsV2Command)[1].args[0].input.ContinuationToken).toBe('page-2')
  })

  it('sends no delete when the slug has no images', async () => {
    s3Mock.on(ListObjectsV2Command).resolves({})

    await persistence().removeImagesOf('lamb-ragu')

    expect(s3Mock.commandCalls(DeleteObjectsCommand)).toHaveLength(0)
  })
})

describe('deleting Recipe Images', () => {
  const s3Mock = mockClient(S3Client)

  beforeEach(() => s3Mock.reset())
  afterAll(() => s3Mock.restore())

  const persistence = () =>
    createDynamoRecipePersistence({
      client: DynamoDBDocumentClient.from(new DynamoDBClient({ region: 'eu-west-2' })),
      s3: new S3Client({ region: 'eu-west-2' }),
      tableName: 'recipes',
      bucketName: 'recipe-images',
    })

  const deletedKeys = () =>
    s3Mock.commandCalls(DeleteObjectsCommand).flatMap((call) => {
      expect(call.args[0].input.Bucket).toBe('recipe-images')
      return call.args[0].input.Delete?.Objects?.map((object) => object.Key) ?? []
    })

  it("deletes each image's three variants", async () => {
    s3Mock.on(DeleteObjectsCommand).resolves({})

    await persistence().deleteImages([coverImageOf('lamb-ragu'), stepImageOf('lamb-ragu', 'step-1')])

    expect(deletedKeys().sort()).toEqual([
      'recipes/lamb-ragu/cover-full.webp',
      'recipes/lamb-ragu/cover-medium.webp',
      'recipes/lamb-ragu/cover-thumb.webp',
      'recipes/lamb-ragu/step-step-1-full.webp',
      'recipes/lamb-ragu/step-step-1-medium.webp',
      'recipes/lamb-ragu/step-step-1-thumb.webp',
    ])
  })

  it('deletes past 1,000 keys in more than one request', async () => {
    s3Mock.on(DeleteObjectsCommand).resolves({})
    const images = Array.from({ length: 400 }, (_, index) => stepImageOf('lamb-ragu', `step-${index}`))

    await persistence().deleteImages(images)

    expect(s3Mock.commandCalls(DeleteObjectsCommand).length).toBeGreaterThan(1)
    expect(new Set(deletedKeys()).size).toBe(1200)
  })

  it('sends nothing for no images', async () => {
    await persistence().deleteImages([])

    expect(s3Mock.commandCalls(DeleteObjectsCommand)).toHaveLength(0)
  })

  it('logs a partial failure without throwing', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined)
    s3Mock.on(DeleteObjectsCommand).resolves({ Errors: [{ Key: 'recipes/lamb-ragu/cover-thumb.webp', Code: 'AccessDenied' }] })

    await expect(persistence().deleteImages([coverImageOf('lamb-ragu')])).resolves.toBeUndefined()

    expect(error).toHaveBeenCalled()
    error.mockRestore()
  })
})

describe('presigning an upload', () => {
  it("signs a PUT to the image's upload key in the image bucket, for the given lifetime", async () => {
    const persistence = createDynamoRecipePersistence({
      client: DynamoDBDocumentClient.from(new DynamoDBClient({ region: 'eu-west-2' })),
      s3: new S3Client({ region: 'eu-west-2' }),
      tableName: 'recipes',
      bucketName: 'recipe-images',
    })

    expect(await persistence.presignUpload(stepImageOf('lamb-ragu', 'step-1'), 900)).toBe('https://signed.example/upload')

    const [, command, options] = (getSignedUrl as jest.Mock).mock.calls[0] as [unknown, PutObjectCommand, { expiresIn: number }]
    expect(command.input).toEqual({ Bucket: 'recipe-images', Key: 'uploads/recipes/lamb-ragu/step-step-1' })
    expect(options).toEqual({ expiresIn: 900 })
  })
})
