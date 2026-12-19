import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb'
import { S3Client, GetObjectCommand, PutObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3'
import { UpdateCommand } from '@aws-sdk/lib-dynamodb'
import type { S3Event } from 'aws-lambda'
import sharp from 'sharp'
import { VARIANTS, parseUploadKey, processedKey, variantKeys, type Variant } from './recipe-image'
import { docClient, findIdBySlug } from './recipe-store'

const s3 = new S3Client({})

const VARIANT_SIZING: Record<Variant, { readonly width: number; readonly quality: number }> = {
  thumb: { width: 400, quality: 80 },
  medium: { width: 800, quality: 85 },
  full: { width: 1200, quality: 90 },
}

type SkipReason = 'unrecognised_key_shape' | 'recipe_not_found' | 'recipe_deleted'

export async function handler(event: S3Event): Promise<void> {
  const bucketName = process.env.IMAGE_BUCKET_NAME
  if (!bucketName) throw new Error('IMAGE_BUCKET_NAME not set')

  const tableName = process.env.TABLE_NAME
  if (!tableName) throw new Error('TABLE_NAME not set')

  for (const record of event.Records) {
    const key = record.s3.object.key
    const sourceBucket = record.s3.bucket.name
    const deleteSource = () => s3.send(new DeleteObjectCommand({ Bucket: sourceBucket, Key: key }))
    const logSkip = (reason: SkipReason) =>
      console.info({ event: 'resizer.writeback.skipped', reason, key })

    const image = parseUploadKey(key)
    if (!image) {
      logSkip('unrecognised_key_shape')
      await deleteSource()
      continue
    }

    const getResponse = await s3.send(
      new GetObjectCommand({ Bucket: sourceBucket, Key: key }),
    )

    const bodyBytes = await getResponse.Body!.transformToByteArray()
    const imageBuffer = Buffer.from(bodyBytes)

    const keys = variantKeys(image)

    await Promise.all(
      VARIANTS.map(async (variant) => {
        const { width, quality } = VARIANT_SIZING[variant]
        const variantBuffer = await sharp(imageBuffer)
          .resize(width)
          .webp({ quality })
          .toBuffer()

        await s3.send(
          new PutObjectCommand({
            Bucket: bucketName,
            Key: keys[variant],
            ContentType: 'image/webp',
            Body: variantBuffer,
          }),
        )
      }),
    )

    // Resolve the recipe and stamp imageStatus BEFORE deleting the source. The
    // variant PUTs above are idempotent, so if the GSI lookup or UpdateCommand
    // hits a transient error and throws, the source survives and the Lambda retry
    // can regenerate the variants and complete the writeback. Only deliberate,
    // logged skips fall through to the source-delete below.
    const recipeId = await findIdBySlug(image.slug)
    if (!recipeId) {
      logSkip('recipe_not_found')
    } else {
      try {
        await docClient.send(
          new UpdateCommand({
            TableName: tableName,
            Key: { id: recipeId },
            UpdateExpression: 'SET imageStatus.#k = :ts',
            ConditionExpression: 'attribute_exists(id)',
            ExpressionAttributeNames: { '#k': processedKey(image) },
            ExpressionAttributeValues: { ':ts': Date.now() },
          }),
        )
      } catch (error) {
        if (error instanceof ConditionalCheckFailedException) {
          logSkip('recipe_deleted')
        } else {
          throw error
        }
      }
    }

    // Reached only after a successful writeback or a logged skip — never after a
    // thrown transient error, so the source survives for the retry.
    await deleteSource()
  }
}
