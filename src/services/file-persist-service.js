import Boom from '@hapi/boom'
import argon2 from 'argon2'

import { logger } from '~/src/helpers/logging/logger.js'
import { createTimer } from '~/src/helpers/timer.js'
import { client as mongoClient } from '~/src/mongo.js'
import * as repository from '~/src/repositories/file-repository.js'
import {
  cleanupOriginalFiles,
  handlePersistFilesFailure,
  runPersistTransaction,
  withPersistFlowCompletionLogging
} from '~/src/services/file-persist-flow.js'
import {
  completePreTransactionPhase,
  createPersistCopyTasks
} from '~/src/services/file-persist-s3copy.js'
import { getS3Client } from '~/src/services/utils.js'

/**
 * Extends the time-to-live of a file to 30 days and updates the retrieval key.
 * @param {PersistFileRequest[]} files
 * @param {string} persistedRetrievalKey - an updated retrieval key to persist the file
 */
export async function persistFiles(files, persistedRetrievalKey) {
  const client = getS3Client()
  const session = mongoClient.startSession()
  const perfLogger = logger.child({
    log: {
      logger: 'files.persist'
    }
  })
  const totalTimer = createTimer()
  const verifyRetrievalKey = createCachedRetrievalKeyVerifier()

  /** @type {GetAndVerifyFn} */
  const getAndVerifyOnce = (fileId, retrievalKey, timings, fileLogger) =>
    getAndVerify(fileId, retrievalKey, timings, fileLogger, verifyRetrievalKey)

  return withPersistFlowCompletionLogging(perfLogger, totalTimer, async () => {
    /** @type {Promise<PersistFileResult>[] } */
    const updateFiles = createPersistCopyTasks(
      files,
      client,
      perfLogger,
      getAndVerifyOnce
    )
    /** @type {PersistFileResult[]} */
    let copiedFiles = []

    perfLogger.info(
      {
        event: {
          action: 'files.persist.flow',
          category: 'process',
          kind: 'event',
          type: 'start'
        }
      },
      `[persistFiles:perf] Starting persist flow (fileCount=${files.length})`
    )

    try {
      copiedFiles = await completePreTransactionPhase(updateFiles, perfLogger)
      await runPersistTransaction(
        files,
        copiedFiles,
        persistedRetrievalKey,
        session,
        perfLogger
      )
    } catch (err) {
      await handlePersistFilesFailure(
        err,
        files.length,
        updateFiles,
        client,
        perfLogger
      )
      throw err
    } finally {
      await session.endSession()
    }

    await cleanupOriginalFiles(updateFiles, copiedFiles, client, perfLogger)
  })
}

/**
 * Checks a retrieval key against a stored argon2 hash.
 * @param {string} retrievalKeyHash - the stored hash
 * @param {string} retrievalKey - the retrieval key to check
 * @returns {Promise<boolean>}
 */
function verifyRetrievalKeyHash(retrievalKeyHash, retrievalKey) {
  return argon2.verify(retrievalKeyHash, retrievalKey)
}

/**
 * Creates a retrieval key check that runs argon2 once for each pair of stored hash
 * and retrieval key, and shares the result with every later check of the same pair.
 * Files uploaded together share one stored hash, so a submission's files need one
 * argon2 check rather than one each. A file with a different stored hash still gets
 * its own check. The cache lives only as long as the function it returns.
 * @returns {VerifyRetrievalKeyFn}
 */
export function createCachedRetrievalKeyVerifier() {
  /** @type {Map<string, Promise<boolean>>} */
  const results = new Map()

  return (retrievalKeyHash, retrievalKey) => {
    // A NUL separator cannot appear in an argon2 encoded hash
    const cacheKey = `${retrievalKeyHash}\u0000${retrievalKey}`
    let result = results.get(cacheKey)

    if (!result) {
      result = verifyRetrievalKeyHash(retrievalKeyHash, retrievalKey)
      results.set(cacheKey, result)
    }

    return result
  }
}

/**
 * Retrieves a file status from the database, verifying the retrieval key before returning.
 * @param {string} fileId
 * @param {string} retrievalKey
 * @param {PersistFileTimings} [timings]
 * @param {Logger} [perfLogger]
 * @param {VerifyRetrievalKeyFn} [verifyRetrievalKey] - checks the key against the stored hash
 */
export async function getAndVerify(
  fileId,
  retrievalKey,
  timings,
  perfLogger,
  verifyRetrievalKey = verifyRetrievalKeyHash
) {
  const lookupTimer = createTimer()
  const fileStatus = await repository.getByFileId(fileId)
  const lookupMs = lookupTimer.elapsed

  if (timings) {
    timings.lookupMs = lookupMs
  }

  perfLogger?.debug(
    {
      event: {
        action: 'files.persist.mongo_lookup',
        category: 'database',
        duration: lookupMs,
        kind: 'event',
        outcome: 'success',
        reference: fileId,
        type: 'end'
      }
    },
    '[persistFiles:perf] Mongo file lookup completed'
  )

  if (!fileStatus) {
    throw Boom.notFound('File not found')
  }

  const verifyTimer = createTimer()
  const retrievalKeyCorrect = await verifyRetrievalKey(
    fileStatus.retrievalKey,
    retrievalKey
  )
  const verifyMs = verifyTimer.elapsed

  if (timings) {
    timings.verifyMs = verifyMs
  }

  perfLogger?.debug(
    {
      event: {
        action: 'files.persist.retrieval_key_verify',
        category: 'process',
        duration: verifyMs,
        kind: 'event',
        outcome: 'success',
        reference: fileId,
        type: 'end'
      }
    },
    '[persistFiles:perf] Retrieval key verification completed'
  )

  if (!retrievalKeyCorrect) {
    logger.info(
      `[authFailed] Failed authentication attempt for fileId: ${fileId} - incorrect retrieval key - s3Key: ${fileStatus.s3Key}`
    )

    throw Boom.forbidden(`Retrieval key for file ${fileId} is incorrect`)
  }

  logger.info(
    `[authSuccess] Successful authentication for fileId: ${fileId}- s3Key: ${fileStatus.s3Key}`
  )

  return fileStatus
}
/**
 * @import { S3Client } from '@aws-sdk/client-s3'
 * @import { Logger } from 'pino'
 * @import { FormFileUploadStatus } from '~/src/api/types.js'
 * @typedef {{ fileId: string, initiatedRetrievalKey: string }} PersistFileRequest
 * @typedef {{ lookupMs: number, verifyMs: number, copyMs: number, totalMs: number }} PersistFileTimings
 * @typedef {{ fileId: string, s3Bucket: string, oldS3Key: string | null, newS3Key: string, timings: PersistFileTimings }} PersistFileResult
 * @typedef {(retrievalKeyHash: string, retrievalKey: string) => Promise<boolean>} VerifyRetrievalKeyFn
 * @typedef {(fileId: string, retrievalKey: string, timings?: PersistFileTimings, perfLogger?: Logger) => Promise<FormFileUploadStatus>} GetAndVerifyFn
 */
