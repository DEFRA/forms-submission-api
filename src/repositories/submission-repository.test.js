import { FormStatus } from '@defra/forms-model'

import { db } from '~/src/mongo.js'
import { buildMockCollection } from '~/src/repositories/__stubs__/mongo.js'
import {
  STUB_FORM_ID,
  STUB_SUBMISSION_REF,
  buildDbDocument
} from '~/src/repositories/__stubs__/submission.js'
import {
  createSubmissionRecord,
  getEarliestSubmissionDate,
  getSubmissionRecordByReference,
  getSubmissionRecordByRetrievalId,
  getSubmissionRecords,
  getSubmissionRecordsForDate,
  getSubmissionRecordsForUser,
  linkSubmissionRecordsToUser
} from '~/src/repositories/submission-repository.js'

const mockCollection = buildMockCollection()

/**
 * @type {any}
 */
const mockSession = {}

jest.mock('~/src/mongo.js', () => {
  let isPrepared = false
  const collection =
    /** @satisfies {Collection<{draft: FormDefinition}>} */ jest
      .fn()
      .mockImplementation(() => mockCollection)
  return {
    db: {
      collection
    },
    get client() {
      if (!isPrepared) {
        return undefined
      }

      return {
        startSession: () => ({
          endSession: jest.fn().mockResolvedValue(undefined),
          withTransaction: jest.fn(
            /**
             * Mock transaction handler
             * @param {() => Promise<void>} fn
             */
            async (fn) => fn()
          )
        })
      }
    },

    prepareDb() {
      isPrepared = true
      return Promise.resolve()
    }
  }
})

describe('submission repository', () => {
  const submissionDocument = buildDbDocument()

  const submissionRecordInput = structuredClone(buildDbDocument())

  beforeEach(() => {
    jest
      .mocked(db.collection)
      .mockReturnValue(/** @type {any} */ (mockCollection))
  })

  describe('getSubmissionRecords', () => {
    it('should get submission records cursor', () => {
      mockCollection.find.mockReturnValueOnce({
        sort: jest.fn(() => {
          return { next: () => submissionDocument }
        })
      })
      const submissionRecord = getSubmissionRecords(STUB_FORM_ID)
      expect(submissionRecord.next()).toEqual(submissionDocument)
    })

    it('should filter submission records', () => {
      const filter = { 'meta.status': 'submitted' }
      const sort = jest.fn(() => ({ next: () => submissionDocument }))
      mockCollection.find.mockReturnValueOnce({ sort })

      const submissionRecord = getSubmissionRecords(STUB_FORM_ID, filter)

      expect(mockCollection.find).toHaveBeenCalledWith({
        'meta.formId': STUB_FORM_ID,
        ...filter
      })
      expect(sort).toHaveBeenCalledWith('meta.timestamp', 'desc')
      expect(submissionRecord.next()).toEqual(submissionDocument)
    })

    it('should handle get submission record failures', () => {
      mockCollection.find.mockImplementation(() => {
        throw new Error('an error')
      })

      expect(() => getSubmissionRecords(STUB_FORM_ID)).toThrow(
        new Error('an error')
      )
    })
  })

  describe('createSubmissionRecord', () => {
    it('should create a submission record', async () => {
      jest.mocked(
        mockCollection.insertOne.mockResolvedValueOnce({ insertedId: 123 })
      )
      await createSubmissionRecord(submissionRecordInput, mockSession)
      const [insertedSubmissionRecordInput, session] =
        mockCollection.insertOne.mock.calls[0]
      expect(insertedSubmissionRecordInput).toEqual(submissionRecordInput)
      expect(session).toEqual({ session: mockSession })
    })

    it('should handle failures', async () => {
      mockCollection.insertOne.mockRejectedValueOnce(new Error('Failed'))
      await expect(
        createSubmissionRecord(submissionRecordInput, mockSession)
      ).rejects.toThrow(new Error('Failed'))
    })
  })

  describe('getSubmissionRecordByReference', () => {
    it('should get submission record', async () => {
      jest.mocked(
        mockCollection.findOne.mockResolvedValueOnce(submissionDocument)
      )
      const submissionRecord =
        await getSubmissionRecordByReference(STUB_SUBMISSION_REF)
      expect(submissionRecord).toEqual(submissionDocument)
    })

    it('should restrict submission record to citizen credentials', async () => {
      const citizenUser = {
        sub: 'citizen-subject',
        iss: 'https://identity.forms.example'
      }
      mockCollection.findOne.mockResolvedValueOnce(submissionDocument)

      const submissionRecord = await getSubmissionRecordByReference(
        STUB_SUBMISSION_REF,
        citizenUser
      )

      expect(mockCollection.findOne).toHaveBeenCalledWith({
        'meta.referenceNumber': STUB_SUBMISSION_REF,
        'meta.auth.sub': citizenUser.sub,
        'meta.auth.issuer': citizenUser.iss
      })
      expect(submissionRecord).toEqual(submissionDocument)
    })

    it('should handle get submission record failures', async () => {
      mockCollection.findOne.mockImplementation(() => {
        throw new Error('an error')
      })

      await expect(
        getSubmissionRecordByReference(STUB_SUBMISSION_REF)
      ).rejects.toThrow(new Error('an error'))
    })
  })

  describe('getSubmissionRecordByRetrievalId', () => {
    const retrievalId = '0401f929-a1c4-441c-9cd0-d2d847845523'

    it('should get submission record', async () => {
      mockCollection.findOne.mockResolvedValueOnce(submissionDocument)

      const submissionRecord =
        await getSubmissionRecordByRetrievalId(retrievalId)

      expect(mockCollection.findOne).toHaveBeenCalledWith({
        publicRetrievalId: retrievalId
      })
      expect(submissionRecord).toEqual(submissionDocument)
    })

    it('should return null when no submission record is found', async () => {
      mockCollection.findOne.mockResolvedValueOnce(null)

      const submissionRecord =
        await getSubmissionRecordByRetrievalId(retrievalId)

      expect(submissionRecord).toBeNull()
    })

    it('should handle get submission record failures', async () => {
      mockCollection.findOne.mockRejectedValueOnce(new Error('an error'))

      await expect(
        getSubmissionRecordByRetrievalId(retrievalId)
      ).rejects.toThrow(new Error('an error'))
    })
  })

  describe('getSubmissionRecordsForUser', () => {
    const sub = 'a3f1c0de-0000-4000-8000-000000000001'
    const iss = 'https://identity.forms.example'

    it('should find live records of the user for the form', async () => {
      const toArray = jest.fn().mockResolvedValueOnce([submissionDocument])
      mockCollection.find.mockReturnValueOnce({ toArray })

      const result = await getSubmissionRecordsForUser(sub, iss, STUB_FORM_ID)

      expect(result).toEqual([submissionDocument])
      expect(mockCollection.find).toHaveBeenCalledWith({
        'meta.auth.sub': sub,
        'meta.auth.issuer': iss,
        'meta.formId': STUB_FORM_ID,
        'meta.isPreview': { $ne: true }
      })
    })

    it('should filter by preview state', async () => {
      const toArray = jest.fn().mockResolvedValueOnce([])
      mockCollection.find.mockReturnValueOnce({ toArray })

      const result = await getSubmissionRecordsForUser(
        sub,
        iss,
        STUB_FORM_ID,
        FormStatus.Draft
      )

      expect(result).toEqual([])
      expect(mockCollection.find).toHaveBeenCalledWith({
        'meta.auth.sub': sub,
        'meta.auth.issuer': iss,
        'meta.formId': STUB_FORM_ID,
        'meta.isPreview': true,
        'meta.status': FormStatus.Draft
      })
    })

    it('should log and rethrow read failures', async () => {
      mockCollection.find.mockReturnValueOnce({
        toArray: jest.fn().mockRejectedValueOnce(new Error('an error'))
      })

      await expect(
        getSubmissionRecordsForUser(sub, iss, STUB_FORM_ID)
      ).rejects.toThrow(new Error('an error'))
    })
  })

  describe('linkSubmissionRecordsToUser', () => {
    const sub = 'a3f1c0de-0000-4000-8000-000000000001'
    const iss = 'https://identity.forms.example'
    const email = 'user@example.com'

    it('should link the unlinked submissions with the email to the user', async () => {
      mockCollection.updateMany.mockResolvedValueOnce({
        matchedCount: 2,
        modifiedCount: 2
      })

      const result = await linkSubmissionRecordsToUser(
        sub,
        iss,
        STUB_FORM_ID,
        email
      )

      expect(result).toBe(2)
      expect(mockCollection.updateMany).toHaveBeenCalledWith(
        {
          'meta.formId': STUB_FORM_ID,
          'meta.custom.userConfirmationEmail': email,
          'meta.auth.sub': null
        },
        { $set: { 'meta.auth': { sub, issuer: iss } } },
        { collation: { locale: 'en', strength: 2 } }
      )
    })

    it('should log and rethrow update failures', async () => {
      mockCollection.updateMany.mockRejectedValueOnce(new Error('an error'))

      await expect(
        linkSubmissionRecordsToUser(sub, iss, STUB_FORM_ID, email)
      ).rejects.toThrow(new Error('an error'))
    })
  })

  describe('getSubmissionRecordsForDate', () => {
    it('should get submission records cursor', () => {
      mockCollection.find.mockReturnValueOnce({
        sort: jest.fn(() => {
          return { next: () => submissionDocument }
        })
      })
      const date = new Date('2026-02-15')
      const submissionRecord = getSubmissionRecordsForDate(date, undefined)
      expect(submissionRecord.next()).toEqual(submissionDocument)
      expect(mockCollection.find).toHaveBeenCalledWith({
        'meta.timestamp': {
          $gte: new Date('2026-02-15T00:00:00.000Z'),
          $lte: new Date('2026-02-15T23:59:59.999Z')
        }
      })
    })

    it('should apply additional filters', () => {
      const filter = { 'meta.isWelsh': true }
      mockCollection.find.mockReturnValueOnce({
        sort: jest.fn(() => ({ next: () => submissionDocument }))
      })
      const date = new Date('2026-02-15')

      getSubmissionRecordsForDate(date, filter)

      expect(mockCollection.find).toHaveBeenCalledWith({
        'meta.timestamp': {
          $gte: new Date('2026-02-15T00:00:00.000Z'),
          $lte: new Date('2026-02-15T23:59:59.999Z')
        },
        ...filter
      })
    })

    it('should log and throw when error', () => {
      mockCollection.find.mockImplementationOnce(() => {
        throw new Error('db error')
      })
      const date = new Date()
      expect(() => getSubmissionRecordsForDate(date, undefined)).toThrow(
        'db error'
      )
    })
  })

  describe('getEarliestSubmissionDate', () => {
    it('should return the timestamp of the earliest submission', async () => {
      const timestamp = new Date('2025-08-05T10:11:12.000Z')
      mockCollection.findOne.mockResolvedValueOnce({ meta: { timestamp } })

      const result = await getEarliestSubmissionDate()

      expect(result).toEqual(timestamp)
      expect(mockCollection.findOne).toHaveBeenCalledWith(
        { 'meta.timestamp': { $type: 'date' } },
        { sort: { 'meta.timestamp': 1 }, projection: { 'meta.timestamp': 1 } }
      )
    })

    it('should return null when there are no submissions', async () => {
      mockCollection.findOne.mockResolvedValueOnce(null)

      const result = await getEarliestSubmissionDate()

      expect(result).toBeNull()
    })

    it('should log and throw when error', async () => {
      mockCollection.findOne.mockRejectedValueOnce(new Error('db error'))

      await expect(getEarliestSubmissionDate()).rejects.toThrow('db error')
    })
  })
})
