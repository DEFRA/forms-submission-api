/**
 * @typedef {Request<{ Server: { db: Db }, Payload: UploadPayload }>} RequestFileCreate
 */

/**
 * @typedef {{ fileId: string }} FileRetrievalParams
 * @typedef {{ fileId: string, retrievalKey: string }} FileAccessPayload
 * @typedef {{ files: { fileId: string, initiatedRetrievalKey: string }[], persistedRetrievalKey: string }} PersistedRetrievalPayload
 */

/**
 * @typedef {{ link: string }} GetSavedLinkParams
 * @typedef {{ link: string }} DeleteSavedLinkParams
 * @typedef {{ Params: { link: string }, Payload: { securityAnswer: string }}} ValidateSaveAndExit
 * @typedef {{ Params: { link: string }}} ResetSaveAndExit
 */

/**
 * @typedef {object} FileUploadStatus
 * @property {string} fileId - uuid of the file
 * @property {string} filename - filename of file uploaded, if present
 * @property {string} [contentType] - The mime type as declared in the multipart upload
 * @property {('complete'|'rejected'|'pending')} fileStatus - complete or rejected if the virus scan has completed, pending if its still in progress
 * @property {string} [s3Key] - S3 bucket where scanned file is moved
 * @property {string} [s3Bucket] - S3 Path where scanned file is moved. Includes path prefix if set
 * @property {boolean} [hasError] - true/false Only set to true if the file has been rejected or could not be delivered. Reason is supplied in errorMessage field.
 * @property {string} [errorMessage] - Reason why file was rejected. Error message is based on GDS design guidelines and can be show directly to the end-user.
 */

/**
 * @typedef {Omit<FileUploadStatus, 'fileStatus'> & { retrievalKey: string, retrievalKeyIsCaseSensitive?: boolean }} FormFileUploadStatus
 */

/**
 * @typedef {object} SaveAndExitNotify
 * @property {string | null} expireLockId - the lock id for the expiry email job
 * @property {string | null} expireLockTimestamp - the timestamp of the expiry email lock (useful for determining if a lock has been obtained, but the process died or faulted before sending the email)
 * @property {string | null} expireEmailSentTimestamp - the timestamp when the expiry email was sent
 */

/**
 * @typedef {Omit<SaveAndExitRecord, 'form'> & {
 *   form: SaveAndExitRecord['form'] & { title?: string },
 *   expireAt: Date,
 *   version?: number | null,
 *   consumed?: boolean,
 *   notify?: SaveAndExitNotify | null
 * }} SaveAndExitV1Document
 */

/**
 * @typedef {Omit<SaveAndExitV2Record, 'form'> & {
 *   form: SaveAndExitV2Record['form'] & { title?: string },
 *   expireAt: Date,
 *   version?: number | null,
 *   consumed?: boolean,
 *   isDeleted?: boolean,
 *   notify?: SaveAndExitNotify | null
 * }} SaveAndExitV2Document
 */

/**
 * @typedef {SaveAndExitV1Document | SaveAndExitV2Document} SaveAndExitDocument
 */

/**
 * @typedef {FormAdapterSubmissionMessagePayload & { recordCreatedAt: Date, expireAt: Date }} FormSubmissionDocument
 */

/**
 * @typedef {{ referenceNumber: string } & ({ submissionId: ObjectId } | { expireAt: Date })} FormSubmissionReferenceNumberDocument
 */

/**
 * @typedef {{ Params: { formId: string }}} GenerateFormSubmissionsFile
 */

/**
 * @typedef {{ Params: { formId: string }}} GenerateFeedbackSubmissionsFile
 */

/**
 * @typedef {{ Params: { formId: string }}} GenerateSubmissionsDiagnostics
 */

/**
 * @typedef {{ Params: { referenceNumber: string }}} GetSubmissionByReference
 * @typedef {{ Query: { prefix?: string }}} GenerateReferenceNumber
 * @typedef {{ Params: { retrievalId: string }}} GetSubmissionByRetrievalId
 * @typedef {{ Params: { dlq: string }, Query: { visibilityTimeout?: number, waitTimeSeconds?: number }}} DeadLetterQueueRequest
 * @typedef {{ Params: { dlq: string, messageId: string }, Query: { visibilityTimeout?: number, waitTimeSeconds?: number }}} DeadLetterQueueMessageRequest
 */

/**
 * @typedef {object} UploadPayload
 * @property {('initiated'|'pending'|'ready')} uploadStatus - Have all scans completed, can be initiated, pending or ready
 * @property {{retrievalKey: string}} metadata - Extra data and identified set by the requesting service in the /initialize call. Returned exactly as they were presented
 * @property {{file: FileUploadStatus | FileUploadStatus[]}} form - An object representing each field in the multipart request. CDP returns file as a single object for one file, or an array for multiple files.
 * @property {number} numberOfRejectedFiles - Total number of files that have been rejected by the uploader
 */

/**
 * @typedef {{ Query: { date: Date, language?: string }}} GetReportTimelineRequest
 */

/**
 * The citizen-access-token strategy always sets these credentials, so the
 * route reads them as present.
 * @typedef {{ sub: string, iss: string, email?: string }} CitizenCredentials
 * @typedef {{ Query: { formId: string, preview?: FormStatus }, AuthUser: CitizenCredentials, AuthCredentialsExtra: { user: CitizenCredentials } }} GetSaveAndExitRecordsRequest
 * @typedef {{ Params: { link: string }, AuthUser: CitizenCredentials, AuthCredentialsExtra: { user: CitizenCredentials } }} GetSaveAndExitRecordRequest
 * @typedef {{ Params: DeleteSavedLinkParams, AuthUser: CitizenCredentials, AuthCredentialsExtra: { user: CitizenCredentials } }} DeleteSaveAndExitRecordRequest
 * @typedef {{ Query: { formId: string, preview?: FormStatus }, AuthUser: CitizenCredentials, AuthCredentialsExtra: { user: CitizenCredentials } }} GetFormRecordsRequest
 * @typedef {{ Payload: { formId: string }, AuthUser: CitizenCredentials, AuthCredentialsExtra: { user: CitizenCredentials } }} LinkSubmissionsRequest
 */

/**
 * @typedef {Pick<Translator, 't' | 'language'>} SubmissionTranslator
 */

/**
 * @import { FormStatus, SaveAndExitRecord, SaveAndExitV2Record } from '@defra/forms-model'
 * @import { FormAdapterSubmissionMessagePayload } from '@defra/forms-engine-plugin/engine/types.js'
 * @import { Translator } from '@defra/forms-engine-plugin/engine/i18n/types.js'
 * @import { Request } from '@hapi/hapi'
 * @import { Db, ObjectId } from 'mongodb'
 */
