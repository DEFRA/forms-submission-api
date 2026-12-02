import { FormStatus } from '@defra/forms-engine-plugin/types'

import { logger } from '~/src/helpers/logging/logger.js'
import { getSubmissionRecords } from '~/src/repositories/submission-repository.js'
import { generateSubmissionsDiagnostics } from '~/src/services/diagnostics.js'
import { getFormDefinitionIfExists } from '~/src/services/forms-service.js'

jest.mock('~/src/repositories/submission-repository.js')
jest.mock('~/src/services/forms-service.js')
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

/**
 * Mocks the submission records cursor
 * @param {{ referenceNumber: string, versionMetadata?: object }[]} metas - the meta of each submission
 */
function mockSubmissions(metas) {
  /**
   * Yields a record for each meta, like the database cursor
   * @yields {{ meta: object }}
   */
  async function* cursor() {
    for (const meta of metas) {
      yield await Promise.resolve({ meta })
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
    expect(result).toEqual({
      missingFormVersionInSubmission: 0,
      missingFormDefinitionDraftVersion: false,
      missingFormDefinitionLiveVersion: false
    })
    expect(logger.warn).not.toHaveBeenCalled()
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
  })
})

/**
 * @import { FormDefinition } from '@defra/forms-model'
 */
