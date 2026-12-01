import { FormStatus } from '@defra/forms-engine-plugin/types'

import { logger } from '~/src/helpers/logging/logger.js'
import { generateSubmissionsDiagnostics } from '~/src/services/diagnostics.js'
import { getFormDefinitionIfExists } from '~/src/services/forms-service.js'
import { generateFormSubmissionsFile } from '~/src/services/submission-service.js'

jest.mock('~/src/services/forms-service.js')
jest.mock('~/src/services/submission-service.js')
jest.mock('~/src/helpers/logging/logger.js', () => ({
  logger: {
    error: jest.fn(),
    info: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn()
  }
}))

const FORM_ID = '688131eeff67f889d52c66cc'

/**
 * Builds a form definition, with or without a form version
 * @param {boolean} hasFormVersion - whether the definition has a form version
 * @returns {FormDefinition}
 */
function buildDefinition(hasFormVersion) {
  return /** @type {FormDefinition} */ (
    /** @type {unknown} */ ({
      metadata: hasFormVersion ? { $$__formVersion: 3 } : {}
    })
  )
}

/**
 * Mocks the draft and live definitions
 * @param {FormDefinition | undefined} draft - the draft definition
 * @param {FormDefinition | undefined} live - the live definition
 */
function mockDefinitions(draft, live) {
  jest
    .mocked(getFormDefinitionIfExists)
    .mockImplementation((id, state) =>
      Promise.resolve(state === FormStatus.Draft ? draft : live)
    )
}

const rowCounts = { totalRows: 9, failedRows: 2, missingFormVersion: true }

describe('generateSubmissionsDiagnostics', () => {
  test('should return the row counts when both definitions have a form version', async () => {
    mockDefinitions(buildDefinition(true), buildDefinition(true))
    jest.mocked(generateFormSubmissionsFile).mockResolvedValueOnce(rowCounts)

    const result = await generateSubmissionsDiagnostics(FORM_ID)

    expect(getFormDefinitionIfExists).toHaveBeenCalledWith(
      FORM_ID,
      FormStatus.Draft
    )
    expect(getFormDefinitionIfExists).toHaveBeenCalledWith(
      FORM_ID,
      FormStatus.Live
    )
    expect(generateFormSubmissionsFile).toHaveBeenCalledWith(FORM_ID, {
      diagnosticsOnly: true
    })
    expect(result).toEqual({
      ...rowCounts,
      missingFormDefinitionDraftVersion: false,
      missingFormDefinitionLiveVersion: false
    })
    expect(logger.warn).not.toHaveBeenCalled()
    expect(logger.info).toHaveBeenCalledWith(
      `[submissionsDiagnostics] Complete: form ${FORM_ID}: failedRows=2 totalRows=9 ` +
        'missingFormVersion=true missingFormDefinitionDraftVersion=false missingFormDefinitionLiveVersion=false'
    )
  })

  test('should keep the definition counts alongside the row counts', async () => {
    mockDefinitions(buildDefinition(false), buildDefinition(false))
    jest.mocked(generateFormSubmissionsFile).mockResolvedValueOnce(rowCounts)

    const result = await generateSubmissionsDiagnostics(FORM_ID)

    expect(result).toEqual({
      ...rowCounts,
      missingFormDefinitionDraftVersion: true,
      missingFormDefinitionLiveVersion: true
    })
    expect(logger.warn).toHaveBeenCalledWith(
      `[submissionsDiagnostics] Form ${FORM_ID} draft definition has no form version: error=Missing form version`
    )
    expect(logger.warn).toHaveBeenCalledWith(
      `[submissionsDiagnostics] Form ${FORM_ID} live definition has no form version: error=Missing form version`
    )
    expect(logger.info).toHaveBeenCalledWith(
      `[submissionsDiagnostics] Complete: form ${FORM_ID}: failedRows=2 totalRows=9 ` +
        'missingFormVersion=true missingFormDefinitionDraftVersion=true missingFormDefinitionLiveVersion=true'
    )
  })

  test('should not count definitions that do not exist', async () => {
    // e.g. a form that has never been published has no live definition
    mockDefinitions(buildDefinition(true), undefined)
    jest.mocked(generateFormSubmissionsFile).mockResolvedValueOnce(rowCounts)

    const result = await generateSubmissionsDiagnostics(FORM_ID)

    expect(result).toEqual({
      ...rowCounts,
      missingFormDefinitionDraftVersion: false,
      missingFormDefinitionLiveVersion: false
    })
    expect(logger.warn).not.toHaveBeenCalled()
  })

  test('should log and return zero counts when the form cannot be checked', async () => {
    mockDefinitions(buildDefinition(true), buildDefinition(true))
    jest
      .mocked(generateFormSubmissionsFile)
      .mockRejectedValueOnce(new Error('Form metadata not found'))

    const result = await generateSubmissionsDiagnostics(FORM_ID)

    expect(result).toEqual({
      totalRows: 0,
      failedRows: 0,
      missingFormVersion: false,
      missingFormDefinitionDraftVersion: false,
      missingFormDefinitionLiveVersion: false
    })
    expect(logger.warn).toHaveBeenCalledWith(
      `[submissionsDiagnostics] Could not check form ${FORM_ID}: Form metadata not found`
    )
  })
})

/**
 * @import { FormDefinition } from '@defra/forms-model'
 */
