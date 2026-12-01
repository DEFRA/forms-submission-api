import { FormStatus } from '@defra/forms-engine-plugin/types'
import { getErrorMessage } from '@defra/forms-model'

import { logger } from '~/src/helpers/logging/logger.js'
import { getFormDefinitionIfExists } from '~/src/services/forms-service.js'
import { generateFormSubmissionsFile } from '~/src/services/submission-service.js'

/**
 * Generates diagnostic information by building the submission rows for one form,
 * and logging the rows that fail.
 * No file is saved or emailed.
 * @param {string} formId - the id of the form
 */
export async function generateSubmissionsDiagnostics(formId) {
  /** @type {SubmissionsDiagnosticsResult} */
  let counts = {
    totalRows: 0,
    failedRows: 0,
    missingFormVersion: false,
    missingFormDefinitionLiveVersion: false,
    missingFormDefinitionDraftVersion: false
  }

  try {
    const draftDefinition = await getFormDefinitionIfExists(
      formId,
      FormStatus.Draft
    )
    if (draftDefinition && !draftDefinition.metadata?.$$__formVersion) {
      counts.missingFormDefinitionDraftVersion = true
      logger.warn(
        `[submissionsDiagnostics] Form ${formId} draft definition has no form version: error=Missing form version`
      )
    }
    const liveDefinition = await getFormDefinitionIfExists(
      formId,
      FormStatus.Live
    )
    if (liveDefinition && !liveDefinition.metadata?.$$__formVersion) {
      counts.missingFormDefinitionLiveVersion = true
      logger.warn(
        `[submissionsDiagnostics] Form ${formId} live definition has no form version: error=Missing form version`
      )
    }
    // Get the row counts in diagnostics mode
    const rowCounts =
      /** @type {Pick<SubmissionsDiagnosticsResult, 'totalRows' | 'failedRows' | 'missingFormVersion'>} */ (
        await generateFormSubmissionsFile(formId, {
          diagnosticsOnly: true
        })
      )

    // Keep the definition counts found above
    counts = { ...counts, ...rowCounts }
  } catch (err) {
    logger.warn(
      `[submissionsDiagnostics] Could not check form ${formId}: ${getErrorMessage(err)}`
    )
  }

  logger.info(
    `[submissionsDiagnostics] Complete: form ${formId}: failedRows=${counts.failedRows} totalRows=${counts.totalRows} ` +
      `missingFormVersion=${counts.missingFormVersion} ` +
      `missingFormDefinitionDraftVersion=${counts.missingFormDefinitionDraftVersion} ` +
      `missingFormDefinitionLiveVersion=${counts.missingFormDefinitionLiveVersion}`
  )

  return counts
}

/**
 * @import { SubmissionsDiagnosticsResult } from '~/src/services/submission-service.js'
 */
