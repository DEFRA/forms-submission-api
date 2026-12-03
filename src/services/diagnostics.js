import { FormStatus } from '@defra/forms-engine-plugin/types'
import { getErrorMessage } from '@defra/forms-model'
import { format } from 'date-fns'

import { logger } from '~/src/helpers/logging/logger.js'
import { getSubmissionRecords } from '~/src/repositories/submission-repository.js'
import {
  getFormDefinitionIfExists,
  getFormMetadataById
} from '~/src/services/forms-service.js'
import { generateSubmissionsFile } from '~/src/services/submission-service.js'

/**
 * @typedef {object} SubmissionsDiagnosticsResult
 * @property {number} missingFormVersionInSubmission - the number of rows with a missing form version
 * @property {boolean} missingFormDefinitionLiveVersion - true if the live form definition has no form version, otherwise false
 * @property {boolean} missingFormDefinitionDraftVersion - true if the draft form definition has no form version, otherwise false
 */

/**
 * Generates diagnostic information by building the submission rows for one form,
 * and logging the rows that fail.
 * No file is saved or emailed.
 * @param {string} formId - the id of the form
 */
export async function generateSubmissionsDiagnostics(formId) {
  /** @type {SubmissionsDiagnosticsResult} */
  const metrics = {
    missingFormVersionInSubmission: 0,
    missingFormDefinitionLiveVersion: false,
    missingFormDefinitionDraftVersion: false
  }

  try {
    const draftDefinition = await getFormDefinitionIfExists(
      formId,
      FormStatus.Draft
    )
    if (draftDefinition && !draftDefinition.metadata?.$$__formVersion) {
      metrics.missingFormDefinitionDraftVersion = true
      logger.warn(
        `[submissionsDiagnostics] Form ${formId} draft definition has no form version: error=Missing form version`
      )
    }
    const liveDefinition = await getFormDefinitionIfExists(
      formId,
      FormStatus.Live
    )
    if (liveDefinition && !liveDefinition.metadata?.$$__formVersion) {
      metrics.missingFormDefinitionLiveVersion = true
      logger.warn(
        `[submissionsDiagnostics] Form ${formId} live definition has no form version: error=Missing form version`
      )
    }

    const maxDate = new Date(2030, 1, 1)
    let earliestMissingSubmissionVersion = maxDate
    const submissionsCursor = getSubmissionRecords(formId)
    for await (const submission of submissionsCursor) {
      if (!submission.meta.versionMetadata?.versionNumber) {
        metrics.missingFormVersionInSubmission++
        logger.warn(
          `[submissionsDiagnostics] Submission of form ${formId} reference ${submission.meta.referenceNumber} has no form version: error=Missing form version`
        )
      } else {
        // Track the earliest submission with a version
        // i.e. when did versions start appearing in submission
        if (submission.recordCreatedAt < earliestMissingSubmissionVersion) {
          earliestMissingSubmissionVersion = submission.recordCreatedAt
        }
      }
    }
    const earliestDate =
      earliestMissingSubmissionVersion === maxDate
        ? 'No earliest date'
        : format(earliestMissingSubmissionVersion, 'dd/MM/yyyy')
    logger.info(
      `[submissionsDiagnostics] Earliest submission with version: form ${formId} - ${earliestDate}`
    )

    // Dry-run of download file generation
    const metadata = await getFormMetadataById(formId)

    await generateSubmissionsFile(formId, '', metadata.title, {
      diagnostics: true
    })
    logger.info(
      `[submissionsDiagnostics] Successful download file generation: form ${formId}`
    )
  } catch (err) {
    logger.warn(
      `[submissionsDiagnostics] Could not check form ${formId}: ${getErrorMessage(err)}`
    )
  }

  logger.info(
    `[submissionsDiagnostics] Complete: form ${formId}: ` +
      `missingFormVersionInSubmission=${metrics.missingFormVersionInSubmission} ` +
      `missingFormDefinitionDraftVersion=${metrics.missingFormDefinitionDraftVersion} ` +
      `missingFormDefinitionLiveVersion=${metrics.missingFormDefinitionLiveVersion}`
  )

  return metrics
}
