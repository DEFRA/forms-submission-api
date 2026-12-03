import { FormStatus } from '@defra/forms-engine-plugin/types'

import { logger } from '~/src/helpers/logging/logger.js'
import { getSubmissionRecords } from '~/src/repositories/submission-repository.js'
import { generateSubmissionsDiagnostics } from '~/src/services/diagnostics.js'
import {
  getFormDefinitionIfExists,
  getFormMetadataById
} from '~/src/services/forms-service.js'
import { generateSubmissionsFile } from '~/src/services/submission-service.js'

jest.mock('~/src/repositories/submission-repository.js')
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
const FORM_TITLE = 'My form'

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

/**
 * Mocks the submission records cursor
 * @param {{ referenceNumber: string, versionMetadata?: object, recordCreatedAt?: Date }[]} submissions - the meta of each submission, plus an optional creation date
 */
function mockSubmissions(submissions) {
  /**
   * Yields a record for each submission, like the database cursor
   * @yields {{ meta: object, recordCreatedAt?: Date }}
   */
  async function* cursor() {
    for (const { recordCreatedAt, ...meta } of submissions) {
      yield await Promise.resolve({ meta, recordCreatedAt })
    }
  }

  jest
    .mocked(getSubmissionRecords)
    .mockReturnValue(
      /** @type {ReturnType<typeof getSubmissionRecords>} */ (
        /** @type {unknown} */ (cursor())
      )
    )
}

/**
 * The expected earliest-versioned-submission log message
 * @param {string} earliestDate - the formatted date, or 'No earliest date'
 */
function earliest(earliestDate) {
  return `[submissionsDiagnostics] Earliest submission with version: form ${FORM_ID} - ${earliestDate}`
}

const SUCCESS_MESSAGE = `[submissionsDiagnostics] Successful download file generation: form ${FORM_ID}`

/**
 * The expected summary log message
 * @param {number} submissions - submissions with no form version
 * @param {boolean} draft - whether the draft definition has no form version
 * @param {boolean} live - whether the live definition has no form version
 */
function summary(submissions, draft, live) {
  return (
    `[submissionsDiagnostics] Complete: form ${FORM_ID}: ` +
    `missingFormVersionInSubmission=${submissions} ` +
    `missingFormDefinitionDraftVersion=${draft} ` +
    `missingFormDefinitionLiveVersion=${live}`
  )
}

describe('generateSubmissionsDiagnostics', () => {
  beforeEach(() => {
    jest.resetAllMocks()
    mockDefinitions(buildDefinition(true), buildDefinition(true))
    mockSubmissions([])
    jest
      .mocked(getFormMetadataById)
      .mockResolvedValue(
        /** @type {FormMetadata} */ (
          /** @type {unknown} */ ({ id: FORM_ID, title: FORM_TITLE })
        )
      )
  })

  test('should report nothing missing when everything has a form version', async () => {
    mockSubmissions([
      { referenceNumber: 'REF-1', versionMetadata: { versionNumber: 1 } }
    ])

    const result = await generateSubmissionsDiagnostics(FORM_ID)

    expect(getFormDefinitionIfExists).toHaveBeenCalledWith(
      FORM_ID,
      FormStatus.Draft
    )
    expect(getFormDefinitionIfExists).toHaveBeenCalledWith(
      FORM_ID,
      FormStatus.Live
    )
    expect(getSubmissionRecords).toHaveBeenCalledWith(FORM_ID)
    expect(getFormMetadataById).toHaveBeenCalledWith(FORM_ID)
    expect(generateSubmissionsFile).toHaveBeenCalledWith(
      FORM_ID,
      '',
      FORM_TITLE,
      { diagnostics: true }
    )
    expect(result).toEqual({
      missingFormVersionInSubmission: 0,
      missingFormDefinitionDraftVersion: false,
      missingFormDefinitionLiveVersion: false
    })
    expect(logger.warn).not.toHaveBeenCalled()
    expect(logger.info).toHaveBeenCalledWith(SUCCESS_MESSAGE)
    expect(logger.info).toHaveBeenCalledWith(summary(0, false, false))
  })

  test.each([
    { draft: false, live: true },
    { draft: true, live: false }
  ])(
    'should flag only the definition with no form version (draft versioned: $draft, live versioned: $live)',
    async ({ draft, live }) => {
      mockDefinitions(buildDefinition(draft), buildDefinition(live))

      const result = await generateSubmissionsDiagnostics(FORM_ID)

      expect(result).toEqual({
        missingFormVersionInSubmission: 0,
        missingFormDefinitionDraftVersion: !draft,
        missingFormDefinitionLiveVersion: !live
      })
      expect(logger.warn).toHaveBeenCalledTimes(1)
      expect(logger.warn).toHaveBeenCalledWith(
        `[submissionsDiagnostics] Form ${FORM_ID} ${draft ? 'live' : 'draft'} definition has no form version: error=Missing form version`
      )
      expect(logger.info).toHaveBeenCalledWith(summary(0, !draft, !live))
    }
  )

  test('should flag a definition that has no metadata', async () => {
    const definition = /** @type {FormDefinition} */ (
      /** @type {unknown} */ ({})
    )
    mockDefinitions(definition, definition)

    const result = await generateSubmissionsDiagnostics(FORM_ID)

    expect(result.missingFormDefinitionDraftVersion).toBe(true)
    expect(result.missingFormDefinitionLiveVersion).toBe(true)
  })

  test('should not flag definitions that do not exist', async () => {
    mockDefinitions(undefined, undefined)

    const result = await generateSubmissionsDiagnostics(FORM_ID)

    expect(result.missingFormDefinitionDraftVersion).toBe(false)
    expect(result.missingFormDefinitionLiveVersion).toBe(false)
    expect(logger.warn).not.toHaveBeenCalled()
  })

  test('should count and log each submission with no form version', async () => {
    mockSubmissions([
      { referenceNumber: 'REF-1' },
      { referenceNumber: 'REF-2', versionMetadata: { versionNumber: 2 } },
      { referenceNumber: 'REF-3', versionMetadata: {} }
    ])

    const result = await generateSubmissionsDiagnostics(FORM_ID)

    expect(result.missingFormVersionInSubmission).toBe(2)
    expect(logger.warn).toHaveBeenCalledTimes(2)
    for (const reference of ['REF-1', 'REF-3']) {
      expect(logger.warn).toHaveBeenCalledWith(
        `[submissionsDiagnostics] Submission of form ${FORM_ID} reference ${reference} has no form version: error=Missing form version`
      )
    }
    expect(logger.info).toHaveBeenCalledWith(summary(2, false, false))
  })

  test('should log and keep the results gathered before a failure', async () => {
    mockDefinitions(buildDefinition(false), buildDefinition(true))
    jest.mocked(getSubmissionRecords).mockImplementation(() => {
      throw new Error('Database unavailable')
    })

    const result = await generateSubmissionsDiagnostics(FORM_ID)

    expect(result).toEqual({
      missingFormVersionInSubmission: 0,
      missingFormDefinitionDraftVersion: true,
      missingFormDefinitionLiveVersion: false
    })
    expect(logger.warn).toHaveBeenCalledWith(
      `[submissionsDiagnostics] Could not check form ${FORM_ID}: Database unavailable`
    )
    expect(logger.info).toHaveBeenCalledWith(summary(0, true, false))
    expect(generateSubmissionsFile).not.toHaveBeenCalled()
  })

  test('should log a failure of the download file generation and keep the results', async () => {
    mockSubmissions([{ referenceNumber: 'REF-1' }])
    jest
      .mocked(generateSubmissionsFile)
      .mockRejectedValue(new Error('Bad component'))

    const result = await generateSubmissionsDiagnostics(FORM_ID)

    expect(result).toEqual({
      missingFormVersionInSubmission: 1,
      missingFormDefinitionDraftVersion: false,
      missingFormDefinitionLiveVersion: false
    })
    expect(logger.warn).toHaveBeenCalledWith(
      `[submissionsDiagnostics] Could not check form ${FORM_ID}: Bad component`
    )
    expect(logger.info).not.toHaveBeenCalledWith(SUCCESS_MESSAGE)
    expect(logger.info).toHaveBeenCalledWith(summary(1, false, false))
  })

  test('should log the earliest creation date of the submissions that have a form version', async () => {
    mockSubmissions([
      {
        referenceNumber: 'REF-1',
        versionMetadata: { versionNumber: 2 },
        recordCreatedAt: new Date(2025, 10, 20, 12)
      },
      {
        // Earlier, but has no form version so is ignored
        referenceNumber: 'REF-2',
        recordCreatedAt: new Date(2024, 0, 1, 12)
      },
      {
        referenceNumber: 'REF-3',
        versionMetadata: { versionNumber: 1 },
        recordCreatedAt: new Date(2025, 10, 13, 12)
      },
      {
        referenceNumber: 'REF-4',
        versionMetadata: { versionNumber: 3 },
        recordCreatedAt: new Date(2025, 11, 1, 12)
      }
    ])

    const result = await generateSubmissionsDiagnostics(FORM_ID)

    expect(result.missingFormVersionInSubmission).toBe(1)
    expect(logger.info).toHaveBeenCalledWith(earliest('13/11/2025'))
    expect(logger.info).toHaveBeenCalledWith(SUCCESS_MESSAGE)
  })

  test('should log no earliest date when there are no submissions', async () => {
    await generateSubmissionsDiagnostics(FORM_ID)

    expect(logger.info).toHaveBeenCalledWith(earliest('No earliest date'))
  })

  test('should log no earliest date when no submission has a form version', async () => {
    mockSubmissions([
      { referenceNumber: 'REF-1', recordCreatedAt: new Date(2025, 10, 13, 12) },
      {
        referenceNumber: 'REF-2',
        versionMetadata: {},
        recordCreatedAt: new Date(2025, 10, 14, 12)
      }
    ])

    const result = await generateSubmissionsDiagnostics(FORM_ID)

    expect(result.missingFormVersionInSubmission).toBe(2)
    expect(logger.info).toHaveBeenCalledWith(earliest('No earliest date'))
  })

  test('should not log an earliest date when the submissions cannot be read', async () => {
    jest.mocked(getSubmissionRecords).mockImplementation(() => {
      throw new Error('Database unavailable')
    })

    await generateSubmissionsDiagnostics(FORM_ID)

    expect(logger.info).not.toHaveBeenCalledWith(
      expect.stringContaining('Earliest submission with version')
    )
  })

  test('should log and stop when a form definition cannot be fetched', async () => {
    jest
      .mocked(getFormDefinitionIfExists)
      .mockRejectedValue(new Error('Manager unavailable'))

    const result = await generateSubmissionsDiagnostics(FORM_ID)

    expect(result).toEqual({
      missingFormVersionInSubmission: 0,
      missingFormDefinitionDraftVersion: false,
      missingFormDefinitionLiveVersion: false
    })
    expect(getFormDefinitionIfExists).toHaveBeenCalledTimes(1)
    expect(getSubmissionRecords).not.toHaveBeenCalled()
    expect(logger.warn).toHaveBeenCalledWith(
      `[submissionsDiagnostics] Could not check form ${FORM_ID}: Manager unavailable`
    )
    expect(logger.info).toHaveBeenCalledWith(summary(0, false, false))
  })

  test('should log and keep the results when the form metadata cannot be fetched', async () => {
    mockDefinitions(buildDefinition(true), buildDefinition(false))
    mockSubmissions([{ referenceNumber: 'REF-1' }])
    jest
      .mocked(getFormMetadataById)
      .mockRejectedValue(new Error('Form not found'))

    const result = await generateSubmissionsDiagnostics(FORM_ID)

    expect(result).toEqual({
      missingFormVersionInSubmission: 1,
      missingFormDefinitionDraftVersion: false,
      missingFormDefinitionLiveVersion: true
    })
    expect(generateSubmissionsFile).not.toHaveBeenCalled()
    expect(logger.warn).toHaveBeenCalledWith(
      `[submissionsDiagnostics] Could not check form ${FORM_ID}: Form not found`
    )
    expect(logger.info).not.toHaveBeenCalledWith(SUCCESS_MESSAGE)
    expect(logger.info).toHaveBeenCalledWith(summary(1, false, true))
  })
})

/**
 * @import { FormDefinition, FormMetadata } from '@defra/forms-model'
 */
