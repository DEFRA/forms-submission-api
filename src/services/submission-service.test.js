import { FormStatus } from '@defra/forms-engine-plugin/types'
import { ComponentType } from '@defra/forms-model'
import Boom from '@hapi/boom'
import xlsx from 'xlsx'

import { logger } from '~/src/helpers/logging/logger.js'
import { getSubmissionRecords } from '~/src/repositories/submission-repository.js'
import {
  getFormDefinition,
  getFormDefinitionVersion,
  getFormMetadataById
} from '~/src/services/forms-service.js'
import { sendNotification } from '~/src/services/notify.js'
import { createSubmissionXlsxFile } from '~/src/services/service-helpers.js'
import {
  MAX_CELL_TEXT_LENGTH,
  TRUNCATED_CELL_PREFIX,
  coerceDataValue,
  describeValueShape,
  generateFeedbackSubmissionsFileForAll,
  generateFeedbackSubmissionsFileForForm,
  generateFormSubmissionsFile,
  generateSubmissionsFile,
  getFormModel,
  lookupFormNameById,
  truncateCellValue
} from '~/src/services/submission-service.js'
// @ts-expect-error - import json
import feedbackSubmissions from '~/test/fixtures/feedback-submissions.json'
import { formFeedbackVersions } from '~/test/fixtures/forms-feedback-versions.js'
import { formPaymentVersions } from '~/test/fixtures/forms-payment-versions.js'
// @ts-expect-error - import json
import formSubmissionsWithCopy from '~/test/fixtures/forms-submissions-with-copy.json'
// @ts-expect-error - import json
import formSubmissionsWithGeo from '~/test/fixtures/forms-submissions-with-geo.json'
// @ts-expect-error - import json
import formSubmissionsWithPayments from '~/test/fixtures/forms-submissions-with-payments.json'
// @ts-expect-error - import json
import formSubmissions from '~/test/fixtures/forms-submissions.json'
// @ts-expect-error - import json
import formVersionsWithGeo from '~/test/fixtures/forms-versions-with-geo.json'
// @ts-expect-error - import json
import formVersions from '~/test/fixtures/forms-versions.json'

jest.mock('~/src/repositories/submission-repository.js')
jest.mock('~/src/services/forms-service.js')
jest.mock('~/src/services/service-helpers.js')
jest.mock('~/src/services/notify.js')
jest.mock('~/src/helpers/logging/logger.js', () => ({
  logger: {
    error: jest.fn(),
    info: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn()
  }
}))

describe('Submission service', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  describe('generateSubmissionsFile', () => {
    test('should generate submission file if all valid', async () => {
      const formId = '688131eeff67f889d52c66cc'
      const fileId = 'fc2f96e0-ed20-4e31-81a4-5a4a841aa9a5'
      jest.mocked(getFormMetadataById).mockResolvedValue(
        /** @type {FormMetadata}  */ ({
          title: 'My form',
          notificationEmail: 'enrique.chase@defra.gov.uk'
        })
      )

      const mockAsyncIterator = {
        [Symbol.asyncIterator]: function* () {
          for (const submission of formSubmissions) {
            yield submission
          }
        }
      }

      // @ts-expect-error - resolves to an async iterator like FindCursor<FormSubmissionDocument>
      jest.mocked(getSubmissionRecords).mockReturnValueOnce(mockAsyncIterator)

      const versions = /** @type {Record<string, FormDefinition>} */ (
        /** @type {unknown} */ (formVersions)
      )

      jest
        .mocked(getFormDefinitionVersion)
        .mockImplementation((id, versionNumber) => {
          if (!versionNumber) {
            throw new Error('Expected a version number')
          }

          const version = versions[versionNumber.toString()]

          return Promise.resolve(version)
        })

      jest.mocked(getFormDefinition).mockImplementation(() => {
        // getFormDefinition is called when a submitted form data didn't have an associated version definition.
        // This is likely to be submission from an old form that hasn't been updated since we `from def versioning was implemented.
        // The mock just returns the oldest mock form version
        const oldestDefinitionId = '36'
        const definition = versions[oldestDefinitionId]

        return Promise.resolve(definition)
      })

      const mockCreate = jest
        .mocked(createSubmissionXlsxFile)
        .mockResolvedValueOnce({ fileId })

      const result = await generateFormSubmissionsFile(formId)

      expect(createSubmissionXlsxFile).toHaveBeenCalledWith(
        expect.any(Buffer),
        expect.any(String),
        false
      )
      const buffer = mockCreate.mock.calls[0][0]
      const workbook = xlsx.read(buffer, { type: 'buffer' })

      expect(workbook.Sheets.Sheet1).toBeDefined()

      const sheetAsCsv = xlsx.utils.sheet_to_csv(workbook.Sheets.Sheet1)

      // XLSX escapes double quotes in JSON with another double quote
      const geojson = `[{""id"":""6e9bd871-d9a9-44f8-a065-d02b30782c31"",""type"":""Feature"",""properties"":{""description"":""The quadrangle"",""gridReference"":""ST 000001""},""geometry"":{""coordinates"":[[[-0.14301008297061912,51.50124368719568],[-0.14226083598384776,51.501549070063504],[-0.14205122521880753,51.5013519595378],[-0.1420913634506462,51.501329749847514],[-0.141948649739021,51.501193715259205],[-0.1418995919000281,51.50120482013867],[-0.14168106152902737,51.50100493189194],[-0.14244641795605162,51.500686867437906],[-0.14301008297061912,51.50124368719568]]],""type"":""Polygon""}},{""id"":""36deedeb-54e6-4abf-a32e-233acf35f0cb"",""type"":""Feature"",""properties"":{""description"":""Birdcage walk"",""gridReference"":""ST 000002""},""geometry"":{""coordinates"":[[-0.14075460239675408,51.5002266684821],[-0.12978924563600458,51.50130199419283],[-0.14012872586908998,51.502050031896914]],""type"":""LineString""}},{""type"":""Feature"",""properties"":{""description"":""St James' park"",""gridReference"":""ST 000003""},""geometry"":{""type"":""Point"",""coordinates"":[-0.13359457492299498,51.5026889710461]},""id"":""ea4d3d46-64ac-4f31-87f4-8aa0d8b6ad96""}]`
      const geospatialLink = (/** @type {string} */ ref) =>
        `http://localhost:3000/submission/${ref}/map-review/0b608f84-d2e2-4158-9737-37bd49305fd3/6b4c5b0d-7a49-459e-b9dc-db0b18cbeaa7`

      expect(sheetAsCsv).toBe(
        `Submission reference number,Submission date,Live or draft,Is preview,Submission language,Easter egg,Your email,Country,Phone number,Delivery address,Fave color,Leading space,Site features,Site features link,Pizza flavour 1,Quantity 1,Pizza flavour 2,Quantity 2,Pizza flavour 3,Quantity 3,Pizza flavour 4,Quantity 4,Files,Your email,Confirmation email address
365-DFR-C67,13/11/2025,live,No,English,Chocolate,,,,,,,[],${geospatialLink('365-DFR-C67')},,,,,,,,,,,
549-FBF-C88,13/11/2025,live,No,English,Chocolate,,,,,,,[],${geospatialLink('549-FBF-C88')},,,,,,,,,,,
187-231-E68,27/11/2025,draft,Yes,English,Chocolate,enrique.chase@defra.gov.uk,A,12345,"House name, Forest Hill, Village, Town, M15 5TX","A, C",,[],${geospatialLink('187-231-E68')},,,,,,,,,,d@s.com,
259-0B2-442,28/11/2025,draft,Yes,English,Chocolate,enrique.chase@defra.gov.uk,B,123456789,"House name, Forest Hill, Village, Town, M15 5TX",A,,"${geojson}",${geospatialLink('259-0B2-442')},Cheese,2,Ham,6,,,,,,d@s.com,
F6C-807-B1F,28/11/2025,draft,Yes,English,Kinder,kinder@egg.com,D,123,"Prime Minister & First Lord Of The Treasury 10, Downing Street, London, SW1A 2AA","A, B, C",,[],${geospatialLink('F6C-807-B1F')},Ham,2,Cheese,1,Hawaian,12,,,,d@s.com,
D44-841-706,28/11/2025,draft,Yes,English,Chocolate,kinder@egg.com,A,12345,"House name, Forest Hill, Village, Town, M15 5TX","A, B",,[],${geospatialLink('D44-841-706')},Egg,1,Ham,2,Bacon,4,,,http://localhost:3000/file-download/4444ac6f-7a5c-4bb8-bbd8-459c3700a42e,,
8CC-882-665,28/11/2025,draft,Yes,English,Chocolate,kinder@egg.com,A,123456789,"House name, Forest Hill, Village, Town, M15 5TX","A, C",With leading space,[],${geospatialLink('8CC-882-665')},Cheese,2,Hawaian,12,Cheese,6,,,http://localhost:3000/file-download/99d51a43-8121-4368-8b52-1ae93ebb9b61,,
450-904-A2C,01/12/2025,draft,Yes,Welsh,Chocolate,enrique.chase@defra.gov.uk,D,+447930696579,"Prime Minister & First Lord Of The Treasury 10, Downing Street, London, SW1A 2AA","A, C",,[],${geospatialLink('450-904-A2C')},Ham,2,Pineapple,1,Bacon,5,Cheese,3,http://localhost:3000/file-download/207a6520-f311-4862-9d46-360d14918b4f,,
8C2-7E8-189,02/12/2025,draft,Yes,English,Chocolate,kinder@egg.com,E,12345,"Orchards, Forest Hill, Village, Town, M15 5TX","A, C",With leading space,[],${geospatialLink('8C2-7E8-189')},Egg,9,,,,,,,http://localhost:3000/file-download/e0f661ac-e9be-44ed-a156-e9128a89ce47,,`
      )

      expect(sendNotification).toHaveBeenCalledWith({
        emailAddress: 'enrique.chase@defra.gov.uk',
        templateId: 'dummy',
        personalisation: {
          subject: 'File is ready to download - My form',
          body: "The file you requested for 'My form' is ready to download.\n\n  [Download file](http://localhost:3000/file-download/fc2f96e0-ed20-4e31-81a4-5a4a841aa9a5)\n\n  ^ The link will expire in 90 days.\n\n  From the Defra Forms team.\n  "
        },
        emailReplyToId: 'dummy'
      })

      expect(result).toEqual({ fileId })
    })

    test('should ignore errorDescription when generating column headers', async () => {
      const formId = '688131eeff67f889d52c66cc'
      const fileId = 'fc2f96e0-ed20-4e31-81a4-5a4a841aa9a5'
      jest.mocked(getFormMetadataById).mockResolvedValue(
        /** @type {FormMetadata}  */ ({
          title: 'My form',
          notificationEmail: 'enrique.chase@defra.gov.uk'
        })
      )

      const mockAsyncIterator = {
        [Symbol.asyncIterator]: function* () {
          for (const submission of formSubmissions) {
            yield submission
          }
        }
      }

      // @ts-expect-error - resolves to an async iterator like FindCursor<FormSubmissionDocument>
      jest.mocked(getSubmissionRecords).mockReturnValueOnce(mockAsyncIterator)

      // Set an errorDescription on every component of every version
      const versions = /** @type {Record<string, FormDefinition>} */ (
        /** @type {unknown} */ (structuredClone(formVersions))
      )
      for (const definition of Object.values(versions)) {
        for (const page of definition.pages) {
          if (!('components' in page)) {
            continue
          }
          for (const component of page.components ?? []) {
            Object.assign(component, {
              errorDescription: `Error description for ${component.name}`
            })
          }
        }
      }

      jest
        .mocked(getFormDefinitionVersion)
        .mockImplementation((id, versionNumber) => {
          if (!versionNumber) {
            throw new Error('Expected a version number')
          }

          return Promise.resolve(versions[versionNumber.toString()])
        })

      jest
        .mocked(getFormDefinition)
        .mockImplementation(() => Promise.resolve(versions['36']))

      const mockCreate = jest
        .mocked(createSubmissionXlsxFile)
        .mockResolvedValueOnce({ fileId })

      await generateFormSubmissionsFile(formId)

      const buffer = mockCreate.mock.calls[0][0]
      const workbook = xlsx.read(buffer, { type: 'buffer' })
      const sheetAsCsv = xlsx.utils.sheet_to_csv(workbook.Sheets.Sheet1)
      const [headerRow] = sheetAsCsv.split('\n')

      expect(headerRow).not.toContain('Error description')
      expect(headerRow).toBe(
        'Submission reference number,Submission date,Live or draft,Is preview,Submission language,Easter egg,Your email,Country,Phone number,Delivery address,Fave color,Leading space,Site features,Site features link,Pizza flavour 1,Quantity 1,Pizza flavour 2,Quantity 2,Pizza flavour 3,Quantity 3,Pizza flavour 4,Quantity 4,Files,Your email,Confirmation email address'
      )
    })

    test('should generate submission file with geospatial if all valid', async () => {
      const formId = '688131eeff67f889d52c66cc'
      const fileId = 'fc2f96e0-ed20-4e31-81a4-5a4a841aa9a5'
      jest.mocked(getFormMetadataById).mockResolvedValue(
        /** @type {FormMetadata}  */ ({
          title: 'My form',
          notificationEmail: 'enrique.chase@defra.gov.uk'
        })
      )

      const mockAsyncIterator = {
        [Symbol.asyncIterator]: function* () {
          for (const submission of formSubmissionsWithGeo) {
            yield submission
          }
        }
      }

      // @ts-expect-error - resolves to an async iterator like FindCursor<FormSubmissionDocument>
      jest.mocked(getSubmissionRecords).mockReturnValueOnce(mockAsyncIterator)

      const versions = /** @type {Record<string, FormDefinition>} */ (
        /** @type {unknown} */ (formVersionsWithGeo)
      )

      jest
        .mocked(getFormDefinitionVersion)
        .mockImplementation((id, versionNumber) => {
          if (!versionNumber) {
            throw new Error('Expected a version number')
          }

          const version = versions[versionNumber.toString()]

          return Promise.resolve(version)
        })

      const mockCreate = jest
        .mocked(createSubmissionXlsxFile)
        .mockResolvedValueOnce({ fileId })

      const result = await generateFormSubmissionsFile(formId)

      expect(createSubmissionXlsxFile).toHaveBeenCalledWith(
        expect.any(Buffer),
        expect.any(String),
        false
      )
      const buffer = mockCreate.mock.calls[0][0]
      const workbook = xlsx.read(buffer, { type: 'buffer' })

      expect(workbook.Sheets.Sheet1).toBeDefined()

      const sheetAsCsv = xlsx.utils.sheet_to_csv(workbook.Sheets.Sheet1)

      // XLSX escapes double quotes in JSON with another double quote
      const geojson = `[{""type"":""Feature"",""properties"":{""description"":""Bangor"",""coordinateGridReference"":""SH 58523 68911"",""centroidGridReference"":""SH 58523 68911""},""geometry"":{""type"":""Point"",""coordinates"":[-4.1193627,53.1984038]},""id"":""194c635f-dada-4328-8fea-624750aa6aff""},{""type"":""Feature"",""properties"":{""description"":""Swansea"",""coordinateGridReference"":""SS 53653 94282"",""centroidGridReference"":""SS 53653 94282""},""geometry"":{""type"":""Point"",""coordinates"":[-4.1157394,51.6282728]},""id"":""9669f61c-25d7-422f-ba5a-2265ce9cfa2e""}]`

      expect(sheetAsCsv).toBe(
        `Submission reference number,Submission date,Live or draft,Is preview,Submission language,Optional features,Optional features link,Multisite 1,Multisite 1 link,Confirmation email address
M27-S47-RTH,24/06/2026,draft,Yes,English,"${geojson}",http://localhost:3000/submission/M27-S47-RTH/map-review/2296641a-80e9-4927-bf95-39c265500647/464b78d3-797e-47a7-97aa-43ac37fb9ff6,"[{""id"":""82e3a9c3-3eff-46fb-8ccb-746477ce1ae2"",""type"":""Feature"",""properties"":{""description"":""York"",""coordinateGridReference"":""SE 45519 57686"",""centroidGridReference"":""SE 62615 53567""},""geometry"":{""coordinates"":[[-1.3068627,54.0131965],[-0.9333275,53.8774089],[-0.9003686,54.0325587]],""type"":""LineString""}}]",http://localhost:3000/submission/M27-S47-RTH/map-review/0a206ea7-24c9-4af5-b4ef-f3b79edc1c82/03f409c8-878e-482f-9250-d211d3435540,
F2B-JFE-WA9,24/06/2026,draft,Yes,English,,,,,`
      )

      expect(sendNotification).toHaveBeenCalledWith({
        emailAddress: 'enrique.chase@defra.gov.uk',
        templateId: 'dummy',
        personalisation: {
          subject: 'File is ready to download - My form',
          body: "The file you requested for 'My form' is ready to download.\n\n  [Download file](http://localhost:3000/file-download/fc2f96e0-ed20-4e31-81a4-5a4a841aa9a5)\n\n  ^ The link will expire in 90 days.\n\n  From the Defra Forms team.\n  "
        },
        emailReplyToId: 'dummy'
      })

      expect(result).toEqual({ fileId })
    })
  })

  describe('generateSubmissionsFile with payment data', () => {
    test('should include payment columns when submissions have payment data', async () => {
      const formId = '688131eeff67f889d52c66cc'
      const fileId = 'fc2f96e0-ed20-4e31-81a4-5a4a841aa9a5'
      jest.mocked(getFormMetadataById).mockResolvedValue(
        /** @type {FormMetadata}  */ ({
          title: 'Payment form',
          notificationEmail: 'payments@defra.gov.uk'
        })
      )

      const mockAsyncIterator = {
        [Symbol.asyncIterator]: function* () {
          for (const submission of formSubmissionsWithPayments) {
            yield submission
          }
        }
      }

      // @ts-expect-error - resolves to an async iterator like FindCursor<FormSubmissionDocument>
      jest.mocked(getSubmissionRecords).mockReturnValueOnce(mockAsyncIterator)

      const versions = /** @type {Record<string, FormDefinition>} */ (
        /** @type {unknown} */ (formPaymentVersions)
      )

      jest
        .mocked(getFormDefinitionVersion)
        .mockImplementation((id, versionNumber) => {
          if (!versionNumber) {
            throw new Error('Expected a version number')
          }

          const version = versions[versionNumber.toString()]

          return Promise.resolve(version)
        })

      jest.mocked(getFormDefinition).mockImplementation(() => {
        const version = versions['1']
        return Promise.resolve(version)
      })

      const mockCreate = jest
        .mocked(createSubmissionXlsxFile)
        .mockResolvedValueOnce({ fileId })

      const result = await generateFormSubmissionsFile(formId)

      expect(createSubmissionXlsxFile).toHaveBeenCalledWith(
        expect.any(Buffer),
        expect.any(String),
        false
      )
      const buffer = mockCreate.mock.calls[0][0]
      const workbook = xlsx.read(buffer, { type: 'buffer' })

      expect(workbook.Sheets.Sheet1).toBeDefined()

      const sheetAsCsv = xlsx.utils.sheet_to_csv(workbook.Sheets.Sheet1)

      // Verify headers include payment columns
      expect(sheetAsCsv).toContain('Payment description')
      expect(sheetAsCsv).toContain('Payment amount')
      expect(sheetAsCsv).toContain('Payment reference')
      expect(sheetAsCsv).toContain('Payment date')

      // Verify payment data is present
      expect(sheetAsCsv).toContain('Application fee')
      expect(sheetAsCsv).toContain('£10.50')
      expect(sheetAsCsv).toContain('PAY-123-456')
      expect(sheetAsCsv).toContain('Licence renewal fee')
      expect(sheetAsCsv).toContain('£25.00')
      expect(sheetAsCsv).toContain('PAY-789-012')

      expect(result).toEqual({ fileId })
    })
  })

  describe('generateSubmissionsFile with user confirmation email', () => {
    /**
     * Generate the submissions file for the given records and return it as CSV
     * @param {object[]} submissions - the submission records
     */
    async function generateSheetAsCsv(submissions) {
      const formId = '688131eeff67f889d52c66cc'
      const fileId = 'fc2f96e0-ed20-4e31-81a4-5a4a841aa9a5'
      jest.mocked(getFormMetadataById).mockResolvedValue(
        /** @type {FormMetadata}  */ ({
          title: 'Payment form',
          notificationEmail: 'payments@defra.gov.uk'
        })
      )

      const mockAsyncIterator = {
        [Symbol.asyncIterator]: function* () {
          for (const submission of submissions) {
            yield submission
          }
        }
      }

      // @ts-expect-error - resolves to an async iterator like FindCursor<FormSubmissionDocument>
      jest.mocked(getSubmissionRecords).mockReturnValueOnce(mockAsyncIterator)

      const versions = /** @type {Record<string, FormDefinition>} */ (
        /** @type {unknown} */ (formPaymentVersions)
      )

      jest
        .mocked(getFormDefinitionVersion)
        .mockImplementation((id, versionNumber) => {
          if (!versionNumber) {
            throw new Error('Expected a version number')
          }

          return Promise.resolve(versions[versionNumber.toString()])
        })

      const mockCreate = jest
        .mocked(createSubmissionXlsxFile)
        .mockResolvedValueOnce({ fileId })

      await generateFormSubmissionsFile(formId)

      const buffer = mockCreate.mock.calls[0][0]
      const workbook = xlsx.read(buffer, { type: 'buffer' })

      return xlsx.utils.sheet_to_csv(workbook.Sheets.Sheet1)
    }

    test('should include confirmation email column when a submission has a user confirmation email', async () => {
      const submissions =
        /** @type {{ meta: { custom?: Record<string, unknown> } }[]} */ (
          /** @type {unknown} */ (structuredClone(formSubmissionsWithPayments))
        )
      submissions[0].meta.custom = {
        userConfirmationEmail: 'citizen@example.com'
      }

      const sheetAsCsv = await generateSheetAsCsv(submissions)
      const [headerRow, ...dataRows] = sheetAsCsv.split('\n')

      const headers = headerRow.split(',')
      const emailColumnIndex = headers.indexOf('Confirmation email address')

      expect(emailColumnIndex).toBe(headers.length - 1)

      // Rows are written newest first, so the first submission is the last row
      const [lastRow, ...otherRows] = dataRows.toReversed()
      expect(lastRow.split(',')[emailColumnIndex]).toBe('citizen@example.com')
      for (const otherRow of otherRows) {
        expect(otherRow.split(',')[emailColumnIndex]).toBe('')
      }
    })

    test('should include an empty confirmation email column when no submission has a user confirmation email', async () => {
      const sheetAsCsv = await generateSheetAsCsv(formSubmissionsWithPayments)
      const [headerRow, ...dataRows] = sheetAsCsv.split('\n')

      const headers = headerRow.split(',')
      const emailColumnIndex = headers.indexOf('Confirmation email address')

      expect(emailColumnIndex).toBe(headers.length - 1)
      for (const dataRow of dataRows) {
        expect(dataRow.split(',')[emailColumnIndex]).toBe('')
      }
    })

    test('should include an empty confirmation email column when the user confirmation email is empty', async () => {
      const submissions =
        /** @type {{ meta: { custom?: Record<string, unknown> } }[]} */ (
          /** @type {unknown} */ (structuredClone(formSubmissionsWithPayments))
        )
      submissions[0].meta.custom = { userConfirmationEmail: '' }

      const sheetAsCsv = await generateSheetAsCsv(submissions)
      const [headerRow, ...dataRows] = sheetAsCsv.split('\n')

      const headers = headerRow.split(',')
      const emailColumnIndex = headers.indexOf('Confirmation email address')

      expect(emailColumnIndex).toBe(headers.length - 1)
      for (const dataRow of dataRows) {
        expect(dataRow.split(',')[emailColumnIndex]).toBe('')
      }
    })
  })

  describe('generateSubmissionsFile with copy action', () => {
    test('should include copy action column when submissions have action data and form is enabled', async () => {
      const formId = '688131eeff67f889d52c66cc'
      const fileId = 'fc2f96e0-ed20-4e31-81a4-5a4a841aa9a5'
      jest.mocked(getFormMetadataById).mockResolvedValue(
        /** @type {FormMetadata}  */ ({
          title: 'My form',
          notificationEmail: 'enrique.chase@defra.gov.uk'
        })
      )

      const mockAsyncIterator = {
        [Symbol.asyncIterator]: function* () {
          for (const submission of formSubmissionsWithCopy) {
            yield submission
          }
        }
      }

      // @ts-expect-error - resolves to an async iterator like FindCursor<FormSubmissionDocument>
      jest.mocked(getSubmissionRecords).mockReturnValueOnce(mockAsyncIterator)

      const versions = /** @type {Record<string, FormDefinition>} */ (
        /** @type {unknown} */ (formVersions)
      )
      const getCopyEnabledDefinition = () => ({
        ...versions['36'],
        metadata: {
          ...versions['36'].metadata,
          options: {
            allowCopy: true
          }
        }
      })

      jest
        .mocked(getFormDefinitionVersion)
        .mockImplementation(() => Promise.resolve(getCopyEnabledDefinition()))

      jest.mocked(getFormDefinition).mockImplementation(() => {
        return Promise.resolve(getCopyEnabledDefinition())
      })

      const mockCreate = jest
        .mocked(createSubmissionXlsxFile)
        .mockResolvedValueOnce({ fileId })

      await generateSubmissionsFile(
        formId,
        'enrique.chase@defra.gov.uk',
        'My form',
        { includeFormName: true }
      )

      expect(createSubmissionXlsxFile).toHaveBeenCalledWith(
        expect.any(Buffer),
        expect.any(String),
        false
      )
      const buffer = mockCreate.mock.calls[0][0]
      const workbook = xlsx.read(buffer, { type: 'buffer' })

      expect(workbook.Sheets.Sheet1).toBeDefined()

      const sheetAsCsv = xlsx.utils.sheet_to_csv(workbook.Sheets.Sheet1)

      const headerRow = sheetAsCsv.split('\n')[0].split(',')
      const formNameColumnIndex = headerRow.indexOf('Form name')

      expect(formNameColumnIndex).toBeGreaterThan(0)
      expect(headerRow[formNameColumnIndex - 1]).toBe(
        'Copied from reference number'
      )
      expect(sheetAsCsv).toContain('PRV-REF-001')
      expect(sheetAsCsv).toContain('PRV-REF-004')
    })
  })

  describe('generateSubmissionsFile with diagnostics', () => {
    test('should process every submission but not save or email a file', async () => {
      const formId = '688131eeff67f889d52c66cc'
      jest.mocked(getFormMetadataById).mockResolvedValue(
        /** @type {FormMetadata}  */ ({
          title: 'My form',
          notificationEmail: 'enrique.chase@defra.gov.uk'
        })
      )

      const mockAsyncIterator = {
        [Symbol.asyncIterator]: function* () {
          for (const submission of formSubmissions) {
            yield submission
          }
        }
      }

      // @ts-expect-error - resolves to an async iterator like FindCursor<FormSubmissionDocument>
      jest.mocked(getSubmissionRecords).mockReturnValueOnce(mockAsyncIterator)

      const versions = /** @type {Record<string, FormDefinition>} */ (
        /** @type {unknown} */ (formVersions)
      )

      jest
        .mocked(getFormDefinitionVersion)
        .mockImplementation((id, versionNumber) =>
          Promise.resolve(versions[String(versionNumber)])
        )
      jest
        .mocked(getFormDefinition)
        .mockImplementation(() => Promise.resolve(versions['36']))

      const result = await generateSubmissionsFile(formId, '', 'My form', {
        diagnostics: true
      })

      expect(result).toEqual({ fileId: 'diagnostics' })
      expect(getSubmissionRecords).toHaveBeenCalledWith(formId, undefined)
      expect(getFormDefinitionVersion).toHaveBeenCalled()
      expect(createSubmissionXlsxFile).not.toHaveBeenCalled()
      expect(sendNotification).not.toHaveBeenCalled()
      expect(logger.info).not.toHaveBeenCalledWith(
        `Generated and sent submissions file for form ${formId}`
      )
    })
  })

  describe('generateFeedbackSubmissionsFile', () => {
    test('should generate feedback submission file for a single formId', async () => {
      const formId = '4670365d-5e5a-44aa-99bb-a58c16ba2e9c'
      const fileId = 'f4e249f9-6116-4bb6-8b21-8c6e17f074cd'
      jest
        .mocked(getFormMetadataById)
        .mockResolvedValueOnce(
          /** @type {FormMetadata}  */ ({
            title: 'Source form',
            notificationEmail: 'shared-inbox@defra.gov.uk',
            id: 'some-form-id'
          })
        )
        .mockResolvedValueOnce(
          /** @type {FormMetadata}  */ ({
            title: 'Feedback form',
            notificationEmail: 'not-used@defra.gov.uk'
          })
        )

      const mockAsyncIterator = {
        [Symbol.asyncIterator]: function* () {
          for (const submission of feedbackSubmissions) {
            yield submission
          }
        }
      }

      // @ts-expect-error - resolves to an async iterator like FindCursor<FormSubmissionDocument>
      jest.mocked(getSubmissionRecords).mockReturnValueOnce(mockAsyncIterator)

      jest
        .mocked(getFormDefinitionVersion)
        .mockImplementation((id, versionNumber) => {
          const versions = /** @type {Record<string, FormDefinition>} */ (
            /** @type {unknown} */ (formFeedbackVersions)
          )

          if (!versionNumber) {
            throw new Error('Expected a version number')
          }

          const version = versions[versionNumber.toString()]

          return Promise.resolve(version)
        })

      const mockCreate = jest
        .mocked(createSubmissionXlsxFile)
        .mockResolvedValueOnce({ fileId })

      const result = await generateFeedbackSubmissionsFileForForm(
        formId,
        'enrique.chase@defra.gov.uk'
      )

      expect(createSubmissionXlsxFile).toHaveBeenCalledWith(
        expect.any(Buffer),
        expect.any(String),
        false
      )
      const buffer = mockCreate.mock.calls[0][0]
      const workbook = xlsx.read(buffer, { type: 'buffer' })

      expect(workbook.Sheets.Sheet1).toBeDefined()

      const sheetAsCsv = xlsx.utils.sheet_to_csv(workbook.Sheets.Sheet1)

      expect(sheetAsCsv).toBe(
        `Submission date,Live or draft,Is preview,Submission language,Form name,How you feel about the service,How we could improve this service
28/11/2025,draft,Yes,English,Feedback form,Very satisfied,
28/11/2025,draft,Yes,English,Feedback form,Very satisfied,
01/12/2025,draft,Yes,English,Feedback form,Satisfied,
02/12/2025,draft,Yes,English,Feedback form,Very satisfied,`
      )

      expect(sendNotification).toHaveBeenCalledWith({
        emailAddress: 'enrique.chase@defra.gov.uk',
        templateId: 'dummy',
        personalisation: {
          subject: 'File is ready to download - user feedback for Source form',
          body: "The file you requested for 'user feedback for Source form' is ready to download.\n\n  [Download file](http://localhost:3000/file-download/f4e249f9-6116-4bb6-8b21-8c6e17f074cd)\n\n  ^ The link will expire in 90 days.\n\n  From the Defra Forms team.\n  "
        },
        emailReplyToId: 'dummy'
      })

      expect(result).toEqual({ fileId })
    })

    test('should generate feedback submissions file for all forms', async () => {
      const fileId = 'f4e249f9-6116-4bb6-8b21-8c6e17f074cd'
      jest.mocked(getFormMetadataById).mockResolvedValueOnce(
        /** @type {FormMetadata}  */ ({
          title: 'Example form',
          notificationEmail: 'not-used@defra.gov.uk'
        })
      )

      const mockAsyncIterator = {
        [Symbol.asyncIterator]: function* () {
          for (const submission of feedbackSubmissions) {
            yield submission
          }
        }
      }

      // @ts-expect-error - resolves to an async iterator like FindCursor<FormSubmissionDocument>
      jest.mocked(getSubmissionRecords).mockReturnValueOnce(mockAsyncIterator)

      jest
        .mocked(getFormDefinitionVersion)
        .mockImplementation((id, versionNumber) => {
          const versions = /** @type {Record<string, FormDefinition>} */ (
            /** @type {unknown} */ (formFeedbackVersions)
          )

          if (!versionNumber) {
            throw new Error('Expected a version number')
          }

          const version = versions[versionNumber.toString()]

          return Promise.resolve(version)
        })

      const mockCreate = jest
        .mocked(createSubmissionXlsxFile)
        .mockResolvedValueOnce({ fileId })

      const result = await generateFeedbackSubmissionsFileForAll(
        'my-email@address.com'
      )

      expect(createSubmissionXlsxFile).toHaveBeenCalledWith(
        expect.any(Buffer),
        expect.any(String),
        false
      )
      const buffer = mockCreate.mock.calls[0][0]
      const workbook = xlsx.read(buffer, { type: 'buffer' })

      expect(workbook.Sheets.Sheet1).toBeDefined()

      const sheetAsCsv = xlsx.utils.sheet_to_csv(workbook.Sheets.Sheet1)

      expect(sheetAsCsv).toBe(
        `Submission date,Live or draft,Is preview,Submission language,Form name,How you feel about the service,How we could improve this service
28/11/2025,draft,Yes,English,Example form,Very satisfied,
28/11/2025,draft,Yes,English,Example form,Very satisfied,
01/12/2025,draft,Yes,English,Example form,Satisfied,
02/12/2025,draft,Yes,English,Example form,Very satisfied,`
      )

      expect(sendNotification).toHaveBeenCalledWith({
        emailAddress: 'my-email@address.com',
        templateId: 'dummy',
        personalisation: {
          subject: 'File is ready to download - user feedback (all forms)',
          body: "The file you requested for 'user feedback (all forms)' is ready to download.\n\n  [Download file](http://localhost:3000/file-download/f4e249f9-6116-4bb6-8b21-8c6e17f074cd)\n\n  ^ The link will expire in 90 days.\n\n  From the Defra Forms team.\n  "
        },
        emailReplyToId: 'dummy'
      })

      expect(result).toEqual({ fileId })
    })

    test('should throw if no notification email on metadata', async () => {
      const formId = 'f4e249f9-6116-4bb6-8b21-8c6e17f074cd'
      jest.mocked(getFormMetadataById).mockResolvedValueOnce(
        /** @type {FormMetadata}  */ ({
          title: 'Example form',
          notificationEmail: undefined
        })
      )

      await expect(() => generateFormSubmissionsFile(formId)).rejects.toThrow(
        `Missing notification email for form id ${formId}`
      )
    })
  })

  describe('generateSubmissionsFile with oversized cell values', () => {
    test('should truncate cell values that exceed the Excel cell limit', async () => {
      const formId = '688131eeff67f889d52c66cc'
      const fileId = 'fc2f96e0-ed20-4e31-81a4-5a4a841aa9a5'
      jest.mocked(getFormMetadataById).mockResolvedValue(
        /** @type {FormMetadata}  */ ({
          title: 'My form',
          notificationEmail: 'enrique.chase@defra.gov.uk'
        })
      )

      const oversizedValue = 'x'.repeat(MAX_CELL_TEXT_LENGTH + 100)
      const submissions = structuredClone(formSubmissions)
      const oversizedSubmission = submissions.find(
        (submission) => submission.meta.referenceNumber === '8C2-7E8-189'
      )
      if (!oversizedSubmission) {
        throw new Error('Expected fixture submission 8C2-7E8-189')
      }
      oversizedSubmission.data.main.qHKjBt = oversizedValue

      const mockAsyncIterator = {
        [Symbol.asyncIterator]: function* () {
          for (const submission of submissions) {
            yield submission
          }
        }
      }

      // @ts-expect-error - resolves to an async iterator like FindCursor<FormSubmissionDocument>
      jest.mocked(getSubmissionRecords).mockReturnValueOnce(mockAsyncIterator)

      const versions = /** @type {Record<string, FormDefinition>} */ (
        /** @type {unknown} */ (formVersions)
      )

      jest
        .mocked(getFormDefinitionVersion)
        .mockImplementation((id, versionNumber) =>
          Promise.resolve(versions[String(versionNumber)])
        )
      jest
        .mocked(getFormDefinition)
        .mockImplementation(() => Promise.resolve(versions['36']))

      const mockCreate = jest
        .mocked(createSubmissionXlsxFile)
        .mockResolvedValueOnce({ fileId })

      await generateFormSubmissionsFile(formId)

      const buffer = mockCreate.mock.calls[0][0]
      const workbook = xlsx.read(buffer, { type: 'buffer' })
      const rows = /** @type {string[][]} */ (
        xlsx.utils.sheet_to_json(workbook.Sheets.Sheet1, {
          header: 1,
          raw: false
        })
      )
      const oversizedRow = rows.find((row) => row[0] === '8C2-7E8-189')
      const otherRow = rows.find((row) => row[0] === '365-DFR-C67')

      expect(oversizedRow?.[5]).toHaveLength(MAX_CELL_TEXT_LENGTH)
      expect(oversizedRow?.[5].startsWith(TRUNCATED_CELL_PREFIX)).toBe(true)
      expect(otherRow?.[5]).toBe('Chocolate')
      expect(logger.info).toHaveBeenCalledWith(
        expect.stringContaining('submission reference 8C2-7E8-189')
      )
    })
  })

  describe('generateSubmissionsFile with an answer that cannot be formatted', () => {
    const formId = '688131eeff67f889d52c66cc'

    /**
     * @param {unknown[]} submissions
     * @param {Record<string, FormDefinition>} versions
     */
    function mockData(submissions, versions) {
      jest.mocked(getFormMetadataById).mockResolvedValue(
        /** @type {FormMetadata}  */ ({
          title: 'My form',
          notificationEmail: 'enrique.chase@defra.gov.uk'
        })
      )

      const mockAsyncIterator = {
        [Symbol.asyncIterator]: function* () {
          for (const submission of submissions) {
            yield submission
          }
        }
      }

      // @ts-expect-error - resolves to an async iterator like FindCursor<FormSubmissionDocument>
      jest.mocked(getSubmissionRecords).mockReturnValueOnce(mockAsyncIterator)
      jest
        .mocked(getFormDefinitionVersion)
        .mockImplementation((id, versionNumber) =>
          Promise.resolve(versions[String(versionNumber)])
        )
      jest
        .mocked(getFormDefinition)
        .mockImplementation(() => Promise.resolve(versions['43']))
    }

    /**
     * Changes a question's type in a definition, keeping its name - as the designer does
     * @param {FormDefinition} definition
     * @param {string} name
     * @param {ComponentType} type
     */
    function changeQuestionType(definition, name, type) {
      for (const page of definition.pages) {
        for (const component of 'components' in page
          ? (page.components ?? [])
          : []) {
          if ('name' in component && component.name === name) {
            Object.assign(component, { type, options: {} })
          }
        }
      }
    }

    /** @returns {Record<string, FormDefinition>} */
    function cloneVersions() {
      return structuredClone(
        /** @type {Record<string, FormDefinition>} */ (
          /** @type {unknown} */ (formVersions)
        )
      )
    }

    test('should log the record and field when a stored answer does not match the question type', async () => {
      const versions = cloneVersions()
      // "Easter egg" (qHKjBt) was a text question, changed to a date question
      changeQuestionType(versions['43'], 'qHKjBt', ComponentType.DatePartsField)
      mockData(structuredClone(formSubmissions), versions)

      await expect(generateFormSubmissionsFile(formId)).rejects.toThrow(
        RangeError
      )

      expect(logger.error).toHaveBeenCalledTimes(1)
      const [err, message] = jest.mocked(logger.error).mock.calls[0]
      expect(err).toBeInstanceOf(RangeError)
      expect(message).toBe(
        `[generateSubmissionsFile] Failed to format answer: formId=${formId} _id=692ecd66e0a12b4afa8d5946 ` +
          'submissionRef=8C2-7E8-189 submittedAt=2025-12-02T11:24:38.324Z status=draft recordFormVersion=43 ' +
          'field=qHKjBt title=What easter egg do you want? componentType=DatePartsField ' +
          'repeaterIndex=- valueShape=string(length=9)'
      )
      expect(message).not.toContain('Chocolate')
    })

    test('should log the repeater index and value shape for a repeater answer', async () => {
      const submissions = /** @type {any[]} */ (
        structuredClone(formSubmissions)
      )
      submissions[0].meta.versionMetadata = undefined
      submissions[0].data.repeaters.WVAjEz = [
        { mpDPsu: { day: 1, month: 2, year: 2024 } },
        { mpDPsu: { month: 2, year: 2024 } }
      ]
      const versions = cloneVersions()
      // Version 43 (also the "latest") has the date repeater page
      mockData(submissions, versions)

      await expect(generateFormSubmissionsFile(formId)).rejects.toThrow(
        RangeError
      )

      expect(logger.error).toHaveBeenCalledWith(
        expect.any(RangeError),
        expect.stringContaining(
          "recordFormVersion=none (latest definition used) field=mpDPsu title=What's your date of birth componentType=DatePartsField " +
            'repeaterIndex=1 valueShape=object{month:number,year:number}'
        )
      )
    })
  })

  describe('truncateCellValue', () => {
    const formId = '688131eeff67f889d52c66cc'

    test('should not change a value at the maximum length', () => {
      const value = 'a'.repeat(MAX_CELL_TEXT_LENGTH)

      expect(truncateCellValue(value, formId, 'ABC-123-DEF')).toBe(value)
      expect(logger.info).not.toHaveBeenCalled()
    })

    test('should not change non-text values', () => {
      const date = new Date(2000, 0, 1)

      expect(truncateCellValue(123, formId, 'ABC-123-DEF')).toBe(123)
      expect(truncateCellValue(date, formId, 'ABC-123-DEF')).toBe(date)
      expect(
        truncateCellValue(undefined, formId, 'ABC-123-DEF')
      ).toBeUndefined()
    })

    test('should truncate and prefix a value over the maximum length', () => {
      const value = 'a'.repeat(MAX_CELL_TEXT_LENGTH + 1)
      const result = truncateCellValue(value, formId, 'ABC-123-DEF')

      expect(result).toHaveLength(MAX_CELL_TEXT_LENGTH)
      expect(result).toBe(
        `${TRUNCATED_CELL_PREFIX}${'a'.repeat(MAX_CELL_TEXT_LENGTH - TRUNCATED_CELL_PREFIX.length)}`
      )
      expect(logger.info).toHaveBeenCalledWith(
        `Truncated a cell value of ${MAX_CELL_TEXT_LENGTH + 1} characters for form ${formId}, submission reference ABC-123-DEF`
      )
    })

    test('should log when the submission reference is not available', () => {
      const value = 'a'.repeat(MAX_CELL_TEXT_LENGTH + 1)

      truncateCellValue(value, formId, undefined)

      expect(logger.info).toHaveBeenCalledWith(
        expect.stringContaining('submission reference unavailable')
      )
    })

    test('should not split a surrogate pair', () => {
      const keep = MAX_CELL_TEXT_LENGTH - TRUNCATED_CELL_PREFIX.length
      // Place an emoji (two UTF-16 code units) across the truncation boundary
      const value = `${'a'.repeat(keep - 1)}\u{1F600}${'a'.repeat(100)}`
      const result = /** @type {string} */ (
        truncateCellValue(value, formId, 'ABC-123-DEF')
      )

      expect(result).toBe(`${TRUNCATED_CELL_PREFIX}${'a'.repeat(keep - 1)}`)
    })
  })

  describe('coerceDataValue', () => {
    test('should return undefined', () => {
      expect(
        coerceDataValue(undefined, { type: ComponentType.TextField })
      ).toBeUndefined()
    })
    test('should return a date', () => {
      const expectedDate = new Date(2000, 0, 1)
      const res = coerceDataValue('01/01/2000', {
        type: ComponentType.DatePartsField
      })
      expect(res).toBeInstanceOf(Date)
      expect(res).toEqual(expectedDate)
    })
    test('should return a number', () => {
      const expectedNumber = 123.456
      const res = coerceDataValue('123.456', {
        type: ComponentType.NumberField
      })
      expect(typeof res).toBe('number')
      expect(res).toEqual(expectedNumber)
    })
    test('should return a string', () => {
      const expectedString = 'Some text'
      const res = coerceDataValue('Some text', {
        type: ComponentType.MultilineTextField
      })
      expect(typeof res).toBe('string')
      expect(res).toEqual(expectedString)
    })
  })

  describe('describeValueShape', () => {
    test('should describe null', () => {
      expect(describeValueShape(null)).toBe('null')
    })

    test('should describe an array by its length only', () => {
      expect(describeValueShape([])).toBe('array(0)')
      expect(describeValueShape(['a', 'b', 'c'])).toBe('array(3)')
    })

    test('should describe a string by its length without its content', () => {
      const result = describeValueShape('secret personal data')
      expect(result).toBe('string(length=20)')
      expect(result).not.toContain('secret')
    })

    test('should describe an object by its keys and value types without its values', () => {
      const result = describeValueShape({
        day: 1,
        month: '02',
        nested: { a: 1 },
        flag: true,
        missing: undefined,
        empty: null
      })
      expect(result).toBe(
        'object{day:number,month:string,nested:object,flag:boolean,missing:undefined,empty:object}'
      )
      expect(result).not.toContain('02')
    })

    test('should describe an empty object', () => {
      expect(describeValueShape({})).toBe('object{}')
    })

    test.each([
      [undefined, 'undefined'],
      [42, 'number'],
      [true, 'boolean']
    ])('should describe a primitive %p as %s', (value, expected) => {
      expect(describeValueShape(value)).toBe(expected)
    })
  })

  describe('lookupFormNameById', () => {
    /** @type {SpreadsheetContext} */
    let mockContext
    /** @type {jest.Mock<any, any, any>} */
    let mockSet
    /** @type {jest.Mock<any, any, any>} */
    let mockGet
    beforeEach(() => {
      jest.resetAllMocks()
      mockSet = jest.fn().mockImplementation(() => true)
      mockGet = jest.fn().mockReturnValue('form-name')
      mockContext = {
        caches: {
          // @ts-expect-error - not all context mocked
          formNames: {
            set: mockSet,
            get: mockGet,
            has: () => false
          }
        },
        options: {}
      }
    })

    test('should get and add to cache', async () => {
      jest
        .mocked(getFormMetadataById)
        .mockResolvedValueOnce(
          /** @type {FormMetadata} */ ({ title: 'my title' })
        )
      const res = await lookupFormNameById(mockContext, 'form-id')
      expect(res).toBe('my title')
      expect(mockSet).toHaveBeenCalledWith('form-id', 'my title')
    })

    test('should handle not found', async () => {
      jest.mocked(getFormMetadataById).mockImplementationOnce(() => {
        throw new Error('Not found')
      })
      const res = await lookupFormNameById(mockContext, 'form-id')
      expect(res).toBe('')
      expect(mockSet).toHaveBeenCalledWith('form-id', '')
    })

    test('should get from cache', async () => {
      mockContext.caches.formNames.has = () => true
      const res = await lookupFormNameById(mockContext, 'form-id')
      expect(res).toBe('form-name')
      expect(mockSet).not.toHaveBeenCalled()
    })
  })

  describe('getFormModel', () => {
    const formId = '688131eeff67f889d52c66cc'
    const versionNumber = 36

    /** @type {SpreadsheetContext} */
    let mockContext

    beforeEach(() => {
      mockContext = {
        // @ts-expect-error - not all context mocked
        caches: {
          models: new Map()
        },
        options: {}
      }
    })

    test('should return model from cache when versionNumber is cached', async () => {
      const cachedModel = /** @type {any} */ ({})
      mockContext.caches.models.set(versionNumber, cachedModel)

      const result = await getFormModel(
        mockContext,
        formId,
        versionNumber,
        FormStatus.Live
      )

      expect(result).toBe(cachedModel)
      expect(getFormDefinitionVersion).not.toHaveBeenCalled()
    })

    test('should return cached fallback model and warn when nonExistentVersion key is cached', async () => {
      const nonExistentVersion = -versionNumber
      const cachedFallback = /** @type {any} */ ({})
      mockContext.caches.models.set(nonExistentVersion, cachedFallback)

      const result = await getFormModel(
        mockContext,
        formId,
        versionNumber,
        FormStatus.Live
      )

      expect(result).toBe(cachedFallback)
      expect(logger.warn).toHaveBeenCalledWith(
        `Form version ${versionNumber} was not found for form ID ${formId}. Will use cached latest version instead`
      )
      expect(getFormDefinitionVersion).not.toHaveBeenCalled()
    })

    test('should fetch from DB, cache under versionNumber and return model', async () => {
      const versions = /** @type {Record<string, FormDefinition>} */ (
        /** @type {unknown} */ (formVersions)
      )
      jest
        .mocked(getFormDefinitionVersion)
        .mockResolvedValueOnce(versions['36'])

      const result = await getFormModel(
        mockContext,
        formId,
        versionNumber,
        FormStatus.Live
      )

      expect(getFormDefinitionVersion).toHaveBeenCalledWith(
        formId,
        versionNumber
      )
      expect(result).toBeDefined()
      expect(mockContext.caches.models.get(versionNumber)).toBe(result)
    })

    test('should fall back to latest version on DB 404, cache under nonExistentVersion key and warn', async () => {
      const nonExistentVersion = -versionNumber
      const versions = /** @type {Record<string, FormDefinition>} */ (
        /** @type {unknown} */ (formVersions)
      )
      jest
        .mocked(getFormDefinitionVersion)
        .mockRejectedValueOnce(Boom.notFound())
      jest.mocked(getFormDefinition).mockResolvedValueOnce(versions['36'])

      const result = await getFormModel(
        mockContext,
        formId,
        versionNumber,
        FormStatus.Live
      )

      expect(logger.warn).toHaveBeenCalledWith(
        `Form version ${versionNumber} was not found for form ID ${formId}. Will use latest version instead`
      )
      expect(getFormDefinition).toHaveBeenCalledWith(formId, 'live')
      expect(result).toBeDefined()
      expect(mockContext.caches.models.get(nonExistentVersion)).toBe(result)
      expect(mockContext.caches.models.has(versionNumber)).toBe(false)
    })

    test('should rethrow non-404 Boom errors', async () => {
      const error = Boom.badRequest('Something went wrong')
      jest.mocked(getFormDefinitionVersion).mockRejectedValueOnce(error)

      await expect(
        getFormModel(mockContext, formId, versionNumber, FormStatus.Live)
      ).rejects.toBe(error)
    })

    test('should rethrow non-Boom errors', async () => {
      const error = new Error('Database connection failed')
      jest.mocked(getFormDefinitionVersion).mockRejectedValueOnce(error)

      await expect(
        getFormModel(mockContext, formId, versionNumber, FormStatus.Live)
      ).rejects.toBe(error)
    })
  })
})

/**
 * @import { FormDefinition, FormMetadata } from '@defra/forms-model'
 * @import { SpreadsheetContext } from '~/src/services/submission-service.js'
 */
